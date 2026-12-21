/**
 * Matrix IDE — explorer tree rows and file-type glyphs.
 *
 * Extracted from MatrixIDE so the workbench surface stays readable.
 */

import { useState } from 'react';
import { ChevronRight, FileCode2, Folder } from 'lucide-react';
import type { TreeNode } from './workspace';
import type { RemoteTreeNode } from './remoteWorkspace';

export function FileIcon({ name, kind }: { name: string; kind: 'file' | 'dir' }) {
  if (kind === 'dir') return <span className="ide-fi ide-fi-dir" aria-hidden="true"><Folder size={13} /></span>;
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  const tone =
    ext === 'tsx' || ext === 'ts' ? 'ts'
      : ext === 'js' || ext === 'mjs' || ext === 'cjs' || ext === 'jsx' ? 'js'
        : ext === 'json' ? 'json'
          : ext === 'md' ? 'md'
            : ext === 'css' ? 'css'
              : ext === 'html' ? 'html'
                : ext === 'sh' ? 'sh'
                  : 'txt';
  return <span className={`ide-fi ide-fi-${tone}`} aria-hidden="true"><FileCode2 size={13} /></span>;
}

export function TreeRow({
  node,
  depth,
  activePath,
  expanded,
  onToggle,
  onOpen,
}: {
  node: TreeNode;
  depth: number;
  activePath: string | null;
  expanded: Set<string>;
  onToggle: (path: string) => void;
  onOpen: (path: string) => void;
}) {
  const isOpen = expanded.has(node.path);
  const isActive = activePath === node.path;
  if (node.kind === 'dir') {
    return (
      <div className="ide-tree-branch">
        <button
          type="button"
          className="ide-tree-row ide-tree-dir"
          style={{ paddingLeft: `${8 + depth * 12}px` }}
          onClick={() => onToggle(node.path)}
          aria-expanded={isOpen}
        >
          <span className={`ide-caret ${isOpen ? 'open' : ''}`} aria-hidden="true"><ChevronRight size={12} /></span>
          <FileIcon name={node.name} kind="dir" />
          <span className="ide-tree-label">{node.name}</span>
        </button>
        {isOpen && node.children.map((child) => (
          <TreeRow
            key={child.path}
            node={child}
            depth={depth + 1}
            activePath={activePath}
            expanded={expanded}
            onToggle={onToggle}
            onOpen={onOpen}
          />
        ))}
      </div>
    );
  }
  return (
    <button
      type="button"
      className={`ide-tree-row ide-tree-file ${isActive ? 'active' : ''}`}
      style={{ paddingLeft: `${8 + depth * 12 + 14}px` }}
      onClick={() => onOpen(node.path)}
      title={node.path}
    >
      <FileIcon name={node.name} kind="file" />
      <span className="ide-tree-label">{node.name}</span>
    </button>
  );
}

export function RemoteTreeRow({ node, depth, onOpen }: { node: RemoteTreeNode; depth: number; onOpen: (path: string) => void }) {
  const [open, setOpen] = useState(depth === 0);
  if (node.kind === 'dir') {
    return (
      <div className="ide-tree-branch">
        <button
          type="button"
          className="ide-tree-row ide-tree-dir"
          style={{ paddingLeft: `${8 + depth * 12}px` }}
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
        >
          <span className={`ide-caret ${open ? 'open' : ''}`} aria-hidden="true"><ChevronRight size={12} /></span>
          <FileIcon name={node.name} kind="dir" />
          <span className="ide-tree-label">{node.name}</span>
        </button>
        {open && (node.children || []).map((child) => (
          <RemoteTreeRow key={child.path} node={child} depth={depth + 1} onOpen={onOpen} />
        ))}
      </div>
    );
  }
  return (
    <button
      type="button"
      className="ide-tree-row ide-tree-file"
      style={{ paddingLeft: `${8 + depth * 12}px` }}
      onClick={() => onOpen(node.path)}
    >
      <FileIcon name={node.name} kind="file" />
      <span className="ide-tree-label">{node.name}</span>
    </button>
  );
}
