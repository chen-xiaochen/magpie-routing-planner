/**
 * Hook: Skill Gate (Unified)
 *
 * Merges three hook behaviors into one plugin:
 *   1. PreToolUse(Edit|Write) - block file edits when state is in a blocked state (e.g. "waiting")
 *   2. PostToolUse(Skill)     - set state to "waiting" after a gated skill completes
 *   3. Dynamic gated skill query - read gated skills from plugin-registry.json metadata
 *
 * Usage (CLI):
 *   node plugins/core/hook-skill-gate/index.js --pre-tool   (invoked by PreToolUse hook)
 *   node plugins/core/hook-skill-gate/index.js --post-skill  (invoked by PostToolUse hook)
 *
 * Usage (Programmatic):
 *   const SkillGateHook = require('./index.js');
 *   const hook = new SkillGateHook();
 *   await hook.onActivate(context);
 *   const result = await hook.handle({ event: 'PreToolUse', tool: 'Edit', ... });
 */

'use strict';

var fs = require('fs');
var os = require('os');
var path = require('path');
var { HookPlugin } = require('../../contracts/plugin-interface');
var { StateStore, FileSystemAdapter } = require('../../runtime/state-store');

/**
 * Default configuration values.
 */
var DEFAULT_CONFIG = {
  gatedSkills: [],
  blockedStates: ['waiting'],
  stateKey: 'harness.state',
};

/**
 * Resolve the package root directory from __dirname.
 * Walks up from the hook's location to find the doukui package root.
 * Used to locate plugin-registry.json regardless of installation mode.
 *
 * For global installs, resolves to the global npm package directory.
 * For local installs, resolves to the project's node_modules/doukui.
 *
 * @returns {string}
 */
function resolvePackageRoot() {
  // This hook is at: plugins/core/hook-skill-gate/index.js
  // Package root is three levels up from __dirname
  var dir = path.resolve(__dirname, '../../..');

  // Verify we're at the right location (should contain plugins/ directory)
  for (var i = 0; i < 5; i++) {
    if (fs.existsSync(path.join(dir, 'plugins'))) return dir;
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
    var parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  // Fallback: try to find global doukui in node_modules
  // Check common global npm directories
  var globalPaths = [
    path.join(process.env.APPDATA || '', 'npm', 'node_modules', 'doukui'),
    path.join(process.env.npm_config_prefix || '/usr/local', 'lib', 'node_modules', 'doukui'),
  ];

  for (var j = 0; j < globalPaths.length; j++) {
    if (fs.existsSync(path.join(globalPaths[j], 'plugins'))) {
      return globalPaths[j];
    }
  }

  // Fallback to computed path
  return path.resolve(__dirname, '../../..');
}

/**
 * Resolve the project root directory from CWD.
 * Walks up from process.cwd() to find task.md or .claude/.
 * This works for both global and local hook execution.
 *
 * @param {string} [startDir] - directory to start from (default: process.cwd())
 * @returns {string}
 */
function resolveProjectRoot(startDir) {
  // Always use process.cwd() to find the actual project root
  // This allows hooks to work correctly regardless of installation mode
  var dir = startDir || process.cwd();
  for (var i = 0; i < 10; i++) {
    if (fs.existsSync(path.join(dir, 'task.md'))) return dir;
    if (fs.existsSync(path.join(dir, '.claude'))) return dir;
    var parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

/**
 * Read plugin-registry.json and return skill names that are marked as gated.
 *
 * A skill is considered "gated" if:
 *   - Its plugin.json has metadata.gatedByCode === true, OR
 *   - It appears in the hook-skill-gate config.gatedSkills list
 *
 * Uses packageRoot to locate registry and plugin directories.
 *
 * @param {string} packageRoot - the doukui package root directory
 * @param {object} hookConfig - the hook-skill-gate config section
 * @returns {string[]} array of gated skill names
 */
function discoverGatedSkills(packageRoot, hookConfig) {
  var registryPath = path.join(packageRoot, 'plugins', 'plugin-registry.json');
  var gatedFromMetadata = [];
  var gatedFromConfig = (hookConfig && hookConfig.gatedSkills) || [];

  // 1. Read registry and scan each plugin for metadata.gatedByCode
  try {
    var content = fs.readFileSync(registryPath, 'utf-8');
    var registry = JSON.parse(content);
    var plugins = registry.plugins || [];

    for (var i = 0; i < plugins.length; i++) {
      var entry = plugins[i];
      if (!entry.source) continue;

      // Attempt to read the plugin's plugin.json for metadata
      // Path: plugins/core/{source}/plugin.json
      // BUGFIX: Use entry.source directly (already includes 'hook-' prefix if needed)
      var pluginJsonPath = path.join(
        packageRoot,
        'plugins',
        'core',
        entry.source,
        'plugin.json'
      );
      try {
        var pluginJson = JSON.parse(fs.readFileSync(pluginJsonPath, 'utf-8'));
        if (
          pluginJson.metadata &&
          (pluginJson.metadata.gatedByCode === true ||
            pluginJson.metadata.gatedByHuman === true)
        ) {
          gatedFromMetadata.push(pluginJson.name || entry.name);
        }
      } catch (e) {
        // plugin.json may not exist or be unreadable - skip
      }
    }
  } catch (e) {
    // Registry may not exist - continue with config-only list
  }

  // 2. Merge and deduplicate
  var all = gatedFromMetadata.concat(gatedFromConfig);
  var seen = {};
  var result = [];
  for (var j = 0; j < all.length; j++) {
    if (!seen[all[j]]) {
      seen[all[j]] = true;
      result.push(all[j]);
    }
  }

  return result;
}

/**
 * SkillGateHook - Unified skill gate hook plugin.
 *
 * Extends HookPlugin from the plugin interface contract.
 */
class SkillGateHook extends HookPlugin {
  constructor() {
    super();
    this.name = 'hook-skill-gate';
    this.version = '1.0.0';
    this.description = '统一技能门控 Hook';
    this.trigger = {
      event: 'PreToolUse',
      tools: ['Edit', 'Write'],
      skills: [],
    };
    this.priority = 10;

    /** @type {StateStore|null} */
    this._store = null;
    /** @type {object} */
    this._config = Object.assign({}, DEFAULT_CONFIG);
    /** @type {string} */
    this._projectRoot = '';
    /** @type {string} */
    this._packageRoot = '';
    /** @type {string[]|null} cached gated skills */
    this._gatedSkillsCache = null;
  }

  /**
   * Called during plugin activation.
   * Initializes state store and reads config.
   *
   * @param {PluginContext} context
   */
  async onActivate(context) {
    this._projectRoot = resolveProjectRoot();
    this._packageRoot = resolvePackageRoot();
    var stateFilePath = path.join(this._projectRoot, '.claude-state');
    this._store = new StateStore({ filePath: stateFilePath });

    // Load project-level config from harness-config.yaml
    this._loadProjectConfig();

    // Merge context config if available
    if (context && context.config) {
      var pluginConfig = context.config.getPluginConfig
        ? context.config.getPluginConfig(this.name)
        : null;
      if (pluginConfig) {
        for (var key in pluginConfig) {
          if (pluginConfig.hasOwnProperty(key)) {
            this._config[key] = pluginConfig[key];
          }
        }
      }
    }

    // 计划文件放行目录：Plan 模式审批前唯一可写产物（native Plan mode 把
    // 「当前会话自己的计划文件 ~/.claude/plans/」列为受保护路径的显式例外）。
    // 若不放行，「受控 skill 触发即进 Plan 模式」的流程会死锁：waiting 拦掉
    // 计划文件写入 → ExitPlanMode 无计划可提交 → 审批走不到。harness-config
    // 的 hook-skill-gate.planPaths 可扩展（相对路径按项目根解析）。
    var defaultPlanPaths = [
      path.join(os.homedir(), '.claude', 'plans'),
      path.join(this._projectRoot, 'claude-code-plan'),
      path.join(this._projectRoot, 'docs', 'claude-code-plan'),
    ];
    var projectRoot = this._projectRoot;
    var configuredPlanPaths = (this._config.planPaths || []).map(function (p) {
      return path.isAbsolute(p) ? p : path.join(projectRoot, p);
    });
    this._planPaths = defaultPlanPaths.concat(configuredPlanPaths);

    // Initial discovery of gated skills
    this._gatedSkillsCache = discoverGatedSkills(this._packageRoot, this._config);
  }

  /**
   * Main hook handler.
   * Dispatches to the appropriate sub-handler based on the event type.
   *
   * @param {object} context - hook context
   * @param {string} context.event - 'PreToolUse' or 'PostToolUse'
   * @param {string} [context.tool] - tool name (for PreToolUse)
   * @param {string} [context.skill] - skill name (for PostToolUse)
   * @returns {Promise<{ allowed: boolean, reason?: string, stateChanges?: object[] }>}
   */
  async handle(context) {
    if (!context || !context.event) {
      return { allowed: true };
    }

    if (context.event === 'PreToolUse') {
      return this._handlePreToolUse(context);
    }

    if (context.event === 'PostToolUse') {
      return this._handlePostToolUse(context);
    }

    return { allowed: true };
  }

  /**
   * PreToolUse handler - block Edit/Write when state is in a blocked state.
   *
   * @param {object} context
   * @param {string} context.tool - the tool being used ('Edit', 'Write', etc.)
   * @returns {Promise<{ allowed: boolean, reason?: string }>}
   */
  async _handlePreToolUse(context) {
    var tool = context.tool || '';
    var restrictedTools = ['Edit', 'Write'];

    // Only gate Edit and Write operations
    var isRestricted = false;
    for (var i = 0; i < restrictedTools.length; i++) {
      if (tool === restrictedTools[i]) {
        isRestricted = true;
        break;
      }
    }

    if (!isRestricted) {
      return { allowed: true };
    }

    // Plan 模式的计划文件是审批前唯一可写产物，不受门控拦截（tool_input.file_path
    // 由 harness 保证为绝对路径，Windows 下为反斜杠——比较前归一化）
    var filePath = context.toolInput && context.toolInput.file_path;
    if (filePath && this._isPlanFile(filePath)) {
      return { allowed: true, skipReason: 'plan_file' };
    }

    // Read current state from store
    var currentState = await this._getState();
    var blockedStates = this._config.blockedStates || ['waiting'];

    for (var j = 0; j < blockedStates.length; j++) {
      if (currentState === blockedStates[j]) {
        return {
          allowed: false,
          reason:
            'Blocked: 门控状态为 "' +
            currentState +
            '"（受控 skill 已触发，等待人工确认）。Edit/Write 已拦截；' +
            '人工确认后复位门控：node ' +
            __filename.replace(/\\/g, '/') +
            ' --reset（Plan 模式的计划文件不受限，可继续写方案）',
        };
      }
    }

    return { allowed: true };
  }

  /**
   * 判断 file_path 是否落在计划文件放行目录内。
   * harness 保证 file_path 为绝对路径；Windows 下归一化分隔符并忽略大小写，
   * path.relative 判定包含关系（.. / 相对路径绕不过）。
   * @param {string} filePath
   * @returns {boolean}
   */
  _isPlanFile(filePath) {
    var norm = function (p) {
      var r = path.resolve(String(p).replace(/\\/g, '/'));
      return process.platform === 'win32' ? r.toLowerCase() : r;
    };
    var file = norm(filePath);
    var dirs = this._planPaths || [];
    for (var i = 0; i < dirs.length; i++) {
      var rel = path.relative(norm(dirs[i]), file);
      if (rel && rel.indexOf('..') !== 0 && !path.isAbsolute(rel)) return true;
    }
    return false;
  }

  /**
   * PostToolUse handler - after a gated skill executes, set state to "waiting".
   *
   * @param {object} context
   * @param {string} context.tool - tool name (should be 'Skill')
   * @param {string} [context.skill] - the skill that was executed
   * @param {string} [context.skillName] - alternative field for skill name
   * @returns {Promise<{ allowed: boolean, handled: boolean, newState?: string, stateChanges?: object[] }>}
   */
  async _handlePostToolUse(context) {
    var tool = context.tool || '';
    if (tool !== 'Skill') {
      return { allowed: true, handled: false };
    }

    // Get the skill name from context
    var skillName = context.skill || context.skillName || '';
    if (!skillName) {
      return { allowed: true, handled: false };
    }

    // Refresh gated skills list (dynamic query)
    var gatedSkills = this._getGatedSkills();

    // Check if the skill that just ran is gated
    var isGated = false;
    for (var i = 0; i < gatedSkills.length; i++) {
      if (gatedSkills[i] === skillName) {
        isGated = true;
        break;
      }
    }

    if (!isGated) {
      return { allowed: true, handled: false };
    }

    // WP-S3 风险分级人审豁免（v0.3.2 起默认自动）：当前 plan 声明 风险分级 low
    //   （driver/skill 解析后写 harness.planRisk=low）→ 跳过 waiting 强制暂停。
    //   北极星 1：人审按风险分级——代码改动必审，纯文档/测试补充类不强制。
    //   旧版需 DOUKUI_LOW_RISK_GATE=1 显式授权（双条件），v0.3.2 起该 env 退役：
    //   plan 声明 low 即豁免；未声明风险的 plan 照常完整人审。
    //   状态读取失败 → 不豁免，走正常门控（fail-closed）。
    try {
      var planRisk = this._store ? await this._store.get('harness.planRisk') : undefined;
      if (planRisk === 'low') {
        return {
          allowed: true,
          handled: true,
          newState: (await this._getState()) || 'idle',
          stateChanges: [],
          skipReason: 'low_risk_plan',
        };
      }
    } catch (_e) { /* 状态读取失败 → 不豁免，走正常门控 */ }

    // Set state to "waiting" to pause for human confirmation
    var waitingState = 'waiting';
    await this._setState(waitingState);

    return {
      allowed: true,
      handled: true,
      newState: waitingState,
      stateChanges: [
        {
          key: this._config.stateKey,
          oldValue: await this._getState(),
          newValue: waitingState,
        },
      ],
    };
  }

  /**
   * Get the current list of gated skills.
   * Refreshes from registry on each call for dynamic discovery.
   *
   * @returns {string[]}
   */
  _getGatedSkills() {
    this._gatedSkillsCache = discoverGatedSkills(
      this._packageRoot,
      this._config
    );
    return this._gatedSkillsCache;
  }

  /**
   * Read the current state from the store.
   * @returns {Promise<string|undefined>}
   */
  async _getState() {
    if (!this._store) return undefined;
    return await this._store.get(this._config.stateKey);
  }

  /**
   * Write a new state to the store.
   * @param {string} value
   * @returns {Promise<void>}
   */
  async _setState(value) {
    if (!this._store) return;
    await this._store.set(this._config.stateKey, value);
  }

  /**
   * Load project-level config from harness-config.yaml.
   * Reads CWD/.claude/config/harness-config.yaml and merges hook-skill-gate section.
   */
  _loadProjectConfig() {
    var configPath = path.join(this._projectRoot, '.claude', 'config', 'harness-config.yaml');
    try {
      if (fs.existsSync(configPath)) {
        var content = fs.readFileSync(configPath, 'utf-8');
        var yamlConfig = this._parseSimpleYaml(content);

        // Extract hook-skill-gate specific config
        if (yamlConfig['hook-skill-gate']) {
          var hookConfig = yamlConfig['hook-skill-gate'];
          for (var key in hookConfig) {
            if (hookConfig.hasOwnProperty(key)) {
              this._config[key] = hookConfig[key];
            }
          }
        }
      }
    } catch (e) {
      // Config file doesn't exist or is invalid - use defaults
    }
  }

  /**
   * Minimal YAML-like parser — S8/A3 consolidated.
   *
   * Delegates to the shared `yaml-parser.parseSimpleYaml`. Previously this
   * hook had its own divergent copy (which silently dropped list items and
   * lacked size/depth guards). The shared parser also fixes B4 (top-level
   * scalar arrays now parse correctly).
   * @param {string} content
   * @returns {object}
   */
  _parseSimpleYaml(content) {
    var sharedParser = require('../../runtime/yaml-parser');
    try {
      return sharedParser.parseSimpleYaml(content);
    } catch (_e) {
      // Oversize / over-depth → treat as empty config (preserve old behavior
      // of never throwing from the config-read path)
      return {};
    }
  }

  /**
   * Check if this hook execution should be skipped to prevent double-triggering.
   *
   * Double-triggering can occur when:
   * 1. A hook is registered globally (via global npm install)
   * 2. The same hook is also registered at project level (via local build)
   *
   * We detect this by checking:
   * - Whether HOOK_EXECUTION_ID env var is set (set by first execution)
   * - Whether a marker file exists in the project
   *
   * @returns {boolean} true if this execution should be skipped
   */
  _shouldSkipForDoubleTrigger(context) {
    // 防抖目标：global + project 双重注册对**同一事件**的毫秒级重复执行。
    // 只按「同 event + 同 tool」且 1 秒内判重——旧版「任意 hook 5 秒」会吞掉
    // 合法的相邻调用（如 PreToolUse(Edit) 后紧随的 PostToolUse(Skill)）。
    var key = ((context && context.event) || '') + ':' + ((context && context.tool) || '');
    var markerPath = path.join(this._projectRoot, '.claude', '.hook-execution-marker');

    // If another hook process is marked as active for the same key, skip
    if (fs.existsSync(markerPath)) {
      try {
        var marker = fs.readFileSync(markerPath, 'utf-8');
        var markerData = JSON.parse(marker);

        if (markerData.key === key && markerData.timestamp && (Date.now() - markerData.timestamp) < 1000) {
          return true;
        }
        // Stale / different-key marker — clean it up
        try { fs.unlinkSync(markerPath); } catch (e) { /* ignore */ }
      } catch (e) {
        // Invalid marker, clean up
        try { fs.unlinkSync(markerPath); } catch (e2) { /* ignore */ }
      }
    }

    // Mark this hook as active
    try {
      fs.mkdirSync(path.dirname(markerPath), { recursive: true });
      fs.writeFileSync(
        markerPath,
        JSON.stringify({ timestamp: Date.now(), pid: process.pid, key: key }),
        'utf-8'
      );
    } catch (e) {
      // Failed to write marker, continue anyway
    }

    return false;
  }
}

// --- CLI Entry Point ---
//
// When invoked via `node index.js --pre-tool` or `node index.js --post-skill`,
// reads stdin for the hook context JSON and outputs a JSON result.

/**
 * Read all data from stdin and parse as JSON.
 * Sanitizes input to prevent prototype pollution and limits size.
 * @param {function} callback - callback(error, data)
 */
function readStdin(callback) {
  var chunks = [];
  var totalSize = 0;
  var MAX_SIZE = 1024 * 1024; // 1MB limit

  process.stdin.setEncoding('utf-8');
  process.stdin.on('data', function (chunk) {
    totalSize += chunk.length;
    if (totalSize > MAX_SIZE) {
      process.stdin.destroy();
      callback(new Error('Input exceeds maximum size limit'));
      return;
    }
    chunks.push(chunk);
  });
  process.stdin.on('end', function () {
    var raw = chunks.join('');
    if (!raw.trim()) {
      return callback(null, {});
    }
    try {
      var parsed = JSON.parse(raw);

      // Prevent prototype pollution: strip dangerous keys
      var sanitized = sanitizeObject(parsed);
      callback(null, sanitized);
    } catch (e) {
      callback(new Error('Invalid JSON input'));
    }
  });
  process.stdin.on('error', function (err) {
    callback(new Error('Failed to read stdin'));
  });
}

/**
 * Sanitize an object to prevent prototype pollution attacks.
 * Removes __proto__, constructor, and prototype properties.
 * @param {*} obj - object to sanitize
 * @returns {*} sanitized object
 */
function sanitizeObject(obj) {
  if (obj === null || typeof obj !== 'object') {
    return obj;
  }

  if (Array.isArray(obj)) {
    return obj.map(sanitizeObject);
  }

  var result = {};
  var keys = Object.keys(obj); // Object.keys ignores prototype chain
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];

    // Block dangerous property names that could cause prototype pollution
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      continue;
    }

    // Recursively sanitize nested objects
    try {
      result[key] = sanitizeObject(obj[key]);
    } catch (e) {
      // Skip values that cause errors during sanitization
    }
  }
  return result;
}

/**
 * Normalize a hook stdin payload across harness schemas.
 *
 * Claude Code passes `{ hook_event_name, tool_name, tool_input: {...} }` on
 * stdin; the legacy/programmatic shape is `{ event, tool, skill }`. The gate
 * previously read only the legacy keys, so in real sessions it never saw the
 * tool/skill and the whole gate was inert. Unknown shapes fail open (empty
 * strings) rather than crash.
 * @param {object} raw - sanitized stdin payload
 * @returns {{event: string, tool: string, skill: string, toolInput: object}}
 */
function normalizeHookContext(raw) {
  raw = raw || {};
  var toolInput = raw.tool_input || {};
  return {
    event: raw.hook_event_name || raw.event || '',
    tool: raw.tool_name || raw.tool || '',
    skill: toolInput.skill || toolInput.skillName || raw.skill || raw.skillName || '',
    toolInput: toolInput,
  };
}

/**
 * Main CLI function.
 */
function main() {
  var args = process.argv.slice(2);

  if (args.length === 0) {
    console.error(
      'Usage: node index.js --pre-tool | --post-skill | --post-plan-exit | --reset\n' +
        '  --pre-tool        Run PreToolUse check (reads context from stdin)\n' +
        '  --post-skill      Run PostToolUse handler (reads context from stdin)\n' +
        '  --post-plan-exit  Reset gate after ExitPlanMode approval (reads context from stdin)\n' +
        '  --reset           Reset harness.state to idle (run after human-checkpoint approval)'
    );
    process.exit(1);
  }

  var mode = args[0];
  if (mode !== '--pre-tool' && mode !== '--post-skill' && mode !== '--post-plan-exit' && mode !== '--reset') {
    console.error('Unknown mode: ' + mode);
    console.error('Valid modes: --pre-tool, --post-skill, --post-plan-exit, --reset');
    process.exit(1);
  }

  if (mode === '--reset') {
    var resetHook = new SkillGateHook();
    resetHook
      .onActivate(null)
      .then(function () {
        return resetHook._setState('idle');
      })
      .then(function () {
        process.stdout.write(JSON.stringify({ ok: true, state: 'idle' }) + '\n');
        process.exit(0);
      })
      .catch(function (error) {
        console.error('Hook execution failed: ' + error.message);
        process.exit(1);
      });
    return;
  }

  if (mode === '--post-plan-exit') {
    var planExitHook = new SkillGateHook();
    readStdin(function (err) {
      if (err) {
        console.error('Failed to read stdin: ' + err.message);
        process.exit(1);
      }
      planExitHook
        .onActivate(null)
        .then(function () {
          // ExitPlanMode 审批后自动复位门控（waiting → idle），不再依赖模型记得
          // 跑 --reset。拒绝态的 tool_response 形状官方未文档化（拒绝时是否触发
          // PostToolUse 同样未文档化）；即便拒绝态误复位，Plan 模式本身仍拦截
          // 代码写入，安全由 Plan 模式兜底。
          return planExitHook._setState('idle');
        })
        .then(function () {
          process.stdout.write(JSON.stringify({ ok: true, state: 'idle' }) + '\n');
          process.exit(0);
        })
        .catch(function (error) {
          console.error('Hook execution failed: ' + error.message);
          process.exit(1);
        });
    });
    return;
  }

  readStdin(function (err, payload) {
    if (err) {
      console.error('Failed to read stdin: ' + err.message);
      process.exit(1);
    }

    var hook = new SkillGateHook();

    // Activate the hook (initialize state store, etc.)
    hook
      .onActivate(null)
      .then(function () {
        var context = normalizeHookContext(payload);

        // Check for double-triggering prevention (same event + tool, 1s window).
        // Only for state-changing --post-skill: --pre-tool is a pure read-only
        // check and must NEVER be deduped (parallel Edit calls fire within 1s;
        // skipping them would fail the waiting-block open).
        if (mode === '--post-skill' && hook._shouldSkipForDoubleTrigger(context)) {
          // Skip execution to prevent double-triggering
          process.stdout.write(JSON.stringify({ allowed: true, skipped: true, reason: 'Double-trigger prevention' }) + '\n');
          process.exit(0);
        }

        // Set the event type based on CLI mode
        if (mode === '--pre-tool') {
          context.event = 'PreToolUse';
        } else if (mode === '--post-skill') {
          context.event = 'PostToolUse';
          // Normalize: if tool is not set, default to 'Skill' for post-skill mode
          if (!context.tool) {
            context.tool = 'Skill';
          }
        }

        return hook.handle(context);
      })
      .then(function (result) {
        // PreToolUse 拦截：exit 2 时 harness 只把 stderr 回给模型——原因必须走
        // stderr。旧版把 {allowed, reason} 写 stdout（不在 hook 输出 schema 内，
        // 校验失败回退到空 stderr），模型只看到 "No stderr output"，不知被门控
        // 拦截也不知道如何复位（magpie-plugins 2026-11-30 死锁报告缺陷 3）。
        if (mode === '--pre-tool' && result.allowed === false && result.reason) {
          process.stderr.write(result.reason + '\n');
          process.exit(2);
          return;
        }

        // Output the result as JSON
        process.stdout.write(JSON.stringify(result, null, 2) + '\n');

        // Exit with code 0 if allowed, 2 if blocked (Claude Code hook convention)
        if (result.allowed === false) {
          process.exit(2);
        }
        process.exit(0);
      })
      .catch(function (error) {
        console.error('Hook execution failed: ' + error.message);
        process.exit(1);
      });
  });
}

// Run CLI if executed directly (not required as a module)
if (require.main === module) {
  main();
}

module.exports = SkillGateHook;
module.exports.normalizeHookContext = normalizeHookContext;
