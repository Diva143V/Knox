import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { GraphPhysicsControls } from '../components/graph/GraphPhysicsControls';

describe('GraphPhysicsControls (T-B11)', () => {
  it('renders trigger button when closed and physics controls when open', () => {
    const closed = renderToStaticMarkup(
      React.createElement(GraphPhysicsControls, {
        layoutDirection: 'TB',
        nodeSpacing: 1,
        showFileNodes: true,
        onChangeLayoutDirection: vi.fn(),
        onChangeNodeSpacing: vi.fn(),
        onToggleFileNodes: vi.fn(),
      }),
    );
    expect(closed).toContain('Layout');
    expect(closed).not.toContain('Node Spacing');

    const open = renderToStaticMarkup(
      React.createElement(GraphPhysicsControls, {
        defaultOpen: true,
        layoutDirection: 'LR',
        nodeSpacing: 1.4,
        showFileNodes: false,
        onChangeLayoutDirection: vi.fn(),
        onChangeNodeSpacing: vi.fn(),
        onToggleFileNodes: vi.fn(),
        onReset: vi.fn(),
      }),
    );
    expect(open).toContain('Node Spacing');
    expect(open).toContain('1.4x');
    expect(open).toContain('Left → Right');
    expect(open).toContain('Top → Bottom');
    expect(open).toContain('Show File Nodes');
    expect(open).toContain('Reset');
  });
});
