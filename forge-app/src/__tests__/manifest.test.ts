import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  knoxBegin,
  knoxCheckDiff,
  knoxContext,
  knoxDeleteDecision,
  knoxHandoff,
  knoxRecordDecision,
  knoxResolveDoubt,
  knoxUpdate,
  knoxUpdateDecision,
  knoxWaiveGuardrail,
} from '../actions/index';

const manifestDir = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const manifest = readFileSync(resolve(manifestDir, 'manifest.yml'), 'utf8');

const REQUIRED_ACTIONS = [
  'knox-record-decision',
  'knox-check-guardrails',
  'knox-ask',
  'knox-trace',
  'knox-add-roster-user',
  'knox-create-ticket',
  'knox-import-confluence-adr',
  'knox-begin',
  'knox-context',
  'knox-handoff',
  'knox-update',
  'knox-check-diff',
  'knox-waive-guardrail',
  'knox-resolve-doubt',
  'knox-update-decision',
  'knox-delete-decision',
  'knox-index-jira',
  'knox-index-confluence',
] as const;

describe('manifest.yml (structural)', () => {
  it('declares Forge runtime, SQL, Rovo modules, Jira surfaces, and lifecycle triggers', () => {
    expect(manifest).toContain('name: nodejs22.x');
    expect(manifest).toContain('rovo:agent:');
    expect(manifest).toContain('rovo:mcp:');
    expect(manifest).toContain('sql:');
    expect(manifest).toContain('jira:projectPage:');
    expect(manifest).toContain('jira:issuePanel:');
    expect(manifest).toContain('avi:forge:installed:app');
    expect(manifest).toContain('avi:forge:upgraded:app');
    expect(manifest).toContain('avi:jira:updated:issue');
    expect(manifest).toMatch(/app:\s*\n[\s\S]*rovo:/);
  });

  it('lists all sixteen Knox actions for both Rovo agent and MCP', () => {
    for (const actionKey of REQUIRED_ACTIONS) {
      expect(manifest).toContain(`key: ${actionKey}`);
      expect(manifest).toMatch(
        new RegExp(`rovo:agent:[\\s\\S]*?actions:[\\s\\S]*?- ${actionKey}`),
      );
      expect(manifest).toMatch(
        new RegExp(`rovo:mcp:[\\s\\S]*?tools:[\\s\\S]*?- ${actionKey}`),
      );
    }
  });

  it('requires title, type, required, and description on every action input field', () => {
    const normalized = manifest.replace(/\r\n/g, '\n');

    for (const actionKey of REQUIRED_ACTIONS) {
      const marker = `    - key: ${actionKey}`;
      const start = normalized.indexOf(marker);
      expect(start).toBeGreaterThan(-1);

      const sectionStart = start + marker.length;
      const nextAction = normalized.indexOf('\n    - key: knox-', sectionStart);
      const functionBlock = normalized.indexOf('\n  function:', sectionStart);
      const endCandidates = [nextAction, functionBlock].filter((i) => i >= 0);
      const end = endCandidates.length > 0 ? Math.min(...endCandidates) : normalized.length;
      const section = normalized.slice(sectionStart, end);

      expect(section).toContain('inputs:');

      const fieldNames = [
        ...section.matchAll(/\n        ([a-zA-Z0-9]+):\n          title:/g),
      ].map((match) => match[1]);
      expect(fieldNames.length).toBeGreaterThan(0);

      for (const fieldName of fieldNames) {
        const fieldBlock = section.match(
          new RegExp(
            `        ${fieldName}:\\n([\\s\\S]*?)(?=\\n        [a-zA-Z0-9]+:\\n          title:|\\n    - key:|\\n  function:|$)`,
          ),
        )?.[1];
        expect(fieldBlock).toBeDefined();
        expect(fieldBlock).toMatch(/title:/);
        expect(fieldBlock).toMatch(/type:/);
        expect(fieldBlock).toMatch(/required:/);
        expect(fieldBlock).toMatch(/description:/);
      }
    }
  });
});

describe('manifest action handler wiring', () => {
  it('points Knox actions at the actions module exports', () => {
    expect(manifest).toContain('handler: actions/index.knoxRecordDecision');
    expect(manifest).toContain('handler: actions/index.knoxBegin');
    expect(manifest).toContain('handler: actions/index.knoxContext');
    expect(manifest).toContain('handler: actions/index.knoxHandoff');
    expect(manifest).toContain('handler: actions/index.knoxUpdate');
    expect(manifest).toContain('handler: actions/index.knoxCheckDiff');
    expect(manifest).toContain('handler: actions/index.knoxWaiveGuardrail');
    expect(manifest).toContain('handler: actions/index.knoxResolveDoubt');
    expect(manifest).toContain('handler: actions/index.knoxUpdateDecision');
    expect(manifest).toContain('handler: actions/index.knoxDeleteDecision');
    expect(typeof knoxRecordDecision).toBe('function');
    expect(typeof knoxBegin).toBe('function');
    expect(typeof knoxContext).toBe('function');
    expect(typeof knoxHandoff).toBe('function');
    expect(typeof knoxUpdate).toBe('function');
    expect(typeof knoxCheckDiff).toBe('function');
    expect(typeof knoxWaiveGuardrail).toBe('function');
    expect(typeof knoxResolveDoubt).toBe('function');
    expect(typeof knoxUpdateDecision).toBe('function');
    expect(typeof knoxDeleteDecision).toBe('function');
  });

  it('wires knox-project-page to Custom UI knox-custom-ui while keeping issuePanel on UI Kit', () => {
    expect(manifest).toMatch(
      /jira:projectPage:\s*\n\s*- key: knox-project-page\s*\n\s*resource: knox-custom-ui\s*\n\s*resolver:\s*\n\s*function: project-page-resolver/,
    );
    expect(manifest).toContain('- key: project-page-resolver');
    expect(manifest).toMatch(/- key: knox-custom-ui\s*\n\s*path: custom-ui\/dist/);
    expect(manifest).toMatch(
      /jira:issuePanel:[\s\S]*?resource: knox-issue-panel-ui[\s\S]*?render: native/,
    );
  });
});