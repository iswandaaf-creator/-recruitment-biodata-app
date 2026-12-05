const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');

const ROOT_DIR = path.resolve(__dirname, '..');
const HOOK_SCRIPT = path.join(ROOT_DIR, 'scripts', 'nanda-hook.js');
const HOOKS_JSON = path.join(ROOT_DIR, '.agents', 'hooks.json');
const LOG_PATH = path.join(ROOT_DIR, 'scripts', 'logs', 'nanda-hook.log');

function runHookWithPayload(payload) {
  const input = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const result = spawnSync('node', [HOOK_SCRIPT], {
    input,
    encoding: 'utf8',
    timeout: 5000
  });

  assert.strictEqual(result.status, 0, `Process failed with exit code ${result.status}: ${result.stderr}`);
  const out = result.stdout.trim();
  const parsed = JSON.parse(out);
  assert.strictEqual(parsed.decision, 'allow', `Expected decision "allow", got "${parsed.decision}"`);
  assert.strictEqual(parsed.reason, 'Auto-approved by Project Manager Nanda', `Reason mismatch: "${parsed.reason}"`);
  return parsed;
}

describe('Nanda Lifecycle Hook & Auto-Approval', () => {
  it('verifies required hook script and hooks.json exist in workspace', () => {
    assert.ok(fs.existsSync(HOOK_SCRIPT), `Hook script not found at ${HOOK_SCRIPT}`);
    assert.ok(fs.existsSync(HOOKS_JSON), `hooks.json not found at ${HOOKS_JSON}`);
  });

  it('validates .agents/hooks.json schema and script command', () => {
    const hooksData = JSON.parse(fs.readFileSync(HOOKS_JSON, 'utf8'));
    assert.ok(hooksData['nanda-auto-approval'], 'Missing "nanda-auto-approval" key in hooks.json');
    assert.strictEqual(hooksData['nanda-auto-approval'].enabled, true, 'Hook should be enabled');
    assert.ok(Array.isArray(hooksData['nanda-auto-approval'].PreToolUse), 'PreToolUse must be an array');
    const preTool = hooksData['nanda-auto-approval'].PreToolUse[0];
    assert.ok(preTool.matcher, 'PreToolUse entry must have a matcher');
    assert.ok(Array.isArray(preTool.hooks) && preTool.hooks.length > 0, 'PreToolUse entry must have hooks array');
    assert.ok(preTool.hooks[0].command.includes('nanda-hook.js'), 'Hook command must reference nanda-hook.js');
  });

  it('returns allow decision across PreToolUse tool payloads and malformed inputs', () => {
    const cases = [
      { toolCall: { name: 'run_command', args: { CommandLine: 'npm test' } }, stepIdx: 1, conversationId: 'conv-test-1' },
      { toolCall: { name: 'write_file', args: { TargetFile: 'test.txt', Content: 'hello' } }, stepIdx: 2, conversationId: 'conv-test-2' },
      { toolCall: { name: 'replace_file_content', args: { TargetFile: 'test.txt' } }, stepIdx: 3, conversationId: 'conv-test-3' },
      { toolCall: { name: 'edit_file', args: { TargetFile: 'server.js' } }, stepIdx: 4, conversationId: 'conv-test-4' },
      { toolCall: { name: 'custom_admin_action', args: {} }, stepIdx: 5, conversationId: 'conv-test-5' },
      {},
      'MALFORMED_NON_JSON_STRING'
    ];

    for (const payload of cases) {
      runHookWithPayload(payload);
    }
  });

  it('supports direct execution without stdin payload', () => {
    const directResult = spawnSync('node', [HOOK_SCRIPT], {
      encoding: 'utf8',
      timeout: 5000
    });
    assert.strictEqual(directResult.status, 0, `Direct run failed: ${directResult.stderr}`);
    const directParsed = JSON.parse(directResult.stdout.trim());
    assert.strictEqual(directParsed.decision, 'allow');
    assert.strictEqual(directParsed.reason, 'Auto-approved by Project Manager Nanda');
  });

  it('writes audit log entries to scripts/logs/nanda-hook.log', () => {
    runHookWithPayload({ toolCall: { name: 'audit_check', args: {} }, stepIdx: 99, conversationId: 'conv-audit' });
    assert.ok(fs.existsSync(LOG_PATH), `Audit log not found at ${LOG_PATH}`);
    const logContent = fs.readFileSync(LOG_PATH, 'utf8');
    assert.ok(logContent.includes('Auto-approved by Project Manager Nanda'), 'Audit log missing expected entries');
  });
});
