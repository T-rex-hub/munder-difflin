import { useCallback, useEffect, useState } from 'react';
import { Icon } from './Icon';
import { PixelPanel } from './PixelPanel';

interface DirEntry {
  name: string;
  isDir: boolean;
  size: number;
  mtime: number;
}

interface NodeState {
  rel: string;        // relative to root; '' for root
  name: string;
  isDir: boolean;
  expanded: boolean;
  children?: NodeState[]; // loaded lazily
  loading?: boolean;
  error?: string;
}

export interface FileTreeProps {
  root: string;
  /** Active file (relative path, no leading slash) */
  activeRel?: string;
  onOpenFile: (rel: string) => void;
  onCopyPath: (rel: string) => void;
}

function fmtSize(n: number): string {
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}K`;
  return `${(n / 1024 / 1024).toFixed(1)}M`;
}

const HIDE_PATTERNS = [/^\.git$/, /^node_modules$/, /^out$/, /^dist$/];

const getParentDir = (rel: string) => {
  if (!rel || !rel.includes('/')) return '';
  return rel.slice(0, rel.lastIndexOf('/'));
};

export function FileTree({ root, activeRel, onOpenFile, onCopyPath }: FileTreeProps) {
  const [tree, setTree] = useState<NodeState>({
    rel: '', name: 'root', isDir: true, expanded: true
  });

  const [refreshKey, setRefreshKey] = useState(0);
  const [hoveredBtn, setHoveredBtn] = useState<string | null>(null);
  const [hoveredMenuItem, setHoveredMenuItem] = useState<string | null>(null);

  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    node: NodeState;
  } | null>(null);

  const [modal, setModal] = useState<{
    type: 'createFile' | 'createFolder' | 'rename' | 'delete';
    targetRel: string;
    nameInput?: string;
  } | null>(null);

  useEffect(() => {
    const closeMenu = () => setContextMenu(null);
    window.addEventListener('click', closeMenu);
    return () => window.removeEventListener('click', closeMenu);
  }, []);

  const loadDir = useCallback(async (rel: string) => {
    const res = await window.cth.listDir(root, rel);
    if (!res.ok) return { error: res.error };
    const filtered = res.entries.filter(e => !HIDE_PATTERNS.some(re => re.test(e.name)));
    return { children: filtered.map((e: DirEntry): NodeState => ({
      rel: rel ? `${rel}/${e.name}` : e.name,
      name: e.name,
      isDir: e.isDir,
      expanded: false
    })) };
  }, [root]);

  // Initial root load (and reload on refreshKey change)
  useEffect(() => {
    let cancelled = false;
    setTree({ rel: '', name: 'root', isDir: true, expanded: true });
    (async () => {
      const res = await loadDir('');
      if (cancelled) return;
      setTree(prev => ({ ...prev, ...res }));
    })();
    return () => { cancelled = true; };
  }, [loadDir, refreshKey]);

  /** Update a node deep in the tree by rel path. */
  const updateNode = useCallback((rel: string, patch: Partial<NodeState> | ((n: NodeState) => Partial<NodeState>)) => {
    setTree(prev => {
      const apply = (node: NodeState): NodeState => {
        if (node.rel === rel) {
          const p = typeof patch === 'function' ? patch(node) : patch;
          return { ...node, ...p };
        }
        if (!node.children) return node;
        return { ...node, children: node.children.map(apply) };
      };
      return apply(prev);
    });
  }, []);

  const refreshNodeChildren = useCallback(async (rel: string) => {
    // Root-level: do a full tree reload via refreshKey
    if (rel === '') {
      setRefreshKey(k => k + 1);
      return;
    }
    updateNode(rel, { loading: true });
    const res = await loadDir(rel);
    if ('error' in res && res.error) {
      updateNode(rel, { error: res.error, loading: false });
    } else {
      updateNode(rel, { children: res.children, expanded: true, loading: false, error: undefined });
    }
  }, [loadDir, updateNode]);

  const handleRefresh = useCallback(() => {
    setRefreshKey(k => k + 1);
  }, []);

  const handleCollapseAll = useCallback(() => {
    setTree(prev => {
      const collapse = (node: NodeState): NodeState => {
        if (!node.isDir) return node;
        const children = node.children?.map(collapse);
        return {
          ...node,
          expanded: node.rel === '',
          children
        };
      };
      return collapse(prev);
    });
  }, []);

  const getTargetDir = () => {
    if (!activeRel) return '';
    if (activeRel.includes('.')) {
      return getParentDir(activeRel);
    }
    return activeRel;
  };

  const handleModalConfirm = async () => {
    if (!modal) return;
    const { type, targetRel, nameInput } = modal;
    setModal(null);

    if (type === 'createFile' || type === 'createFolder') {
      const name = nameInput?.trim();
      if (!name) return;
      const relPath = targetRel ? `${targetRel}/${name}` : name;
      if (type === 'createFile') {
        const res = await window.cth.writeFile(root, relPath, '');
        if (res.ok) {
          await refreshNodeChildren(targetRel);
          onOpenFile(relPath);
        } else {
          alert(`Error: ${res.error}`);
        }
      } else {
        const res = await window.cth.mkdir(root, relPath);
        if (res.ok) {
          await refreshNodeChildren(targetRel);
        } else {
          alert(`Error: ${res.error}`);
        }
      }
    } else if (type === 'rename') {
      const name = nameInput?.trim();
      if (!name) return;
      const parentDir = getParentDir(targetRel);
      const newRel = parentDir ? `${parentDir}/${name}` : name;
      const res = await window.cth.rename(root, targetRel, newRel);
      if (res.ok) {
        await refreshNodeChildren(parentDir);
      } else {
        alert(`Error: ${res.error}`);
      }
    } else if (type === 'delete') {
      const res = await window.cth.delete(root, targetRel);
      if (res.ok) {
        const parentDir = getParentDir(targetRel);
        await refreshNodeChildren(parentDir);
      } else {
        alert(`Error: ${res.error}`);
      }
    }
  };

  const toggle = useCallback(async (node: NodeState) => {
    if (!node.isDir) {
      onOpenFile(node.rel);
      return;
    }
    if (node.expanded) {
      updateNode(node.rel, { expanded: false });
      return;
    }
    // Expand: load if not already loaded
    if (!node.children) {
      updateNode(node.rel, { expanded: true, loading: true });
      const res = await loadDir(node.rel);
      if ('error' in res && res.error) {
        updateNode(node.rel, { loading: false, error: res.error });
        return;
      }
      updateNode(node.rel, { loading: false, error: undefined, children: res.children });
    } else {
      updateNode(node.rel, { expanded: true });
    }
  }, [loadDir, onOpenFile, updateNode]);

  const renderNode = (node: NodeState, depth: number): React.ReactNode => {
    if (node.rel === '' && depth === 0) {
      // Render children of root only
      return (
        <div>
          {node.children?.map(c => renderNode(c, 0))}
          {node.loading && <div style={{ padding: 8, fontSize: 12, color: 'var(--cth-ink-500)' }}>loading…</div>}
          {node.error && <div style={{ padding: 8, fontSize: 12, color: 'var(--cth-coral)' }}>{node.error}</div>}
        </div>
      );
    }
    const isActive = activeRel === node.rel;
    return (
      <div key={node.rel}>
        <div
          onClick={() => toggle(node)}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setContextMenu({
              x: e.clientX,
              y: e.clientY,
              node
            });
          }}
          style={{
            display: 'flex', alignItems: 'center', gap: 4,
            padding: '2px 6px',
            paddingLeft: 6 + depth * 14,
            background: isActive ? 'var(--cth-lemon-light)' : 'transparent',
            cursor: 'pointer',
            fontFamily: 'var(--cth-font-ui)',
            fontSize: 12,
            color: 'var(--cth-ink-900)',
            userSelect: 'none'
          }}
        >
          {node.isDir ? (
            <span style={{
              width: 10, display: 'inline-block', textAlign: 'center',
              fontFamily: 'var(--cth-font-mono)', color: 'var(--cth-ink-700)'
            }}>
              {node.expanded ? '▾' : '▸'}
            </span>
          ) : (
            <span style={{ width: 10, display: 'inline-block' }} />
          )}
          <Icon name={node.isDir ? 'folder' : 'code'} />
          <span style={{
            flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
          }}>{node.name}</span>
          <button
            onClick={(e) => { e.stopPropagation(); onCopyPath(node.rel); }}
            title="Copy path to clipboard"
            style={{
              padding: '0 4px',
              fontSize: 10,
              fontFamily: 'var(--cth-font-ui)',
              color: 'var(--cth-ink-500)',
              background: 'transparent', border: 'none', cursor: 'pointer'
            }}
          >copy</button>
        </div>
        {node.isDir && node.expanded && (
          <div>
            {node.loading && (
              <div style={{ padding: '2px 6px', paddingLeft: 24 + depth * 14, fontSize: 12, color: 'var(--cth-ink-500)' }}>
                loading…
              </div>
            )}
            {node.error && (
              <div style={{ padding: '2px 6px', paddingLeft: 24 + depth * 14, fontSize: 12, color: 'var(--cth-coral)' }}>
                {node.error}
              </div>
            )}
            {node.children?.map(c => renderNode(c, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  const actionButtonStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 24,
    height: 24,
    background: 'transparent',
    border: 'none',
    borderRadius: 2,
    cursor: 'pointer',
    color: 'var(--cth-ink-700)',
    padding: 0
  };

  const plusBadgeStyle: React.CSSProperties = {
    position: 'absolute',
    bottom: -4,
    right: -4,
    fontSize: 10,
    fontWeight: 'bold',
    color: 'var(--cth-mint-dark, #2b8c56)',
    textShadow: '1px 1px 0 var(--cth-cream-100), -1px 1px 0 var(--cth-cream-100), 1px -1px 0 var(--cth-cream-100), -1px -1px 0 var(--cth-cream-100)'
  };

  const contextMenuItemStyle: React.CSSProperties = {
    padding: '6px 12px',
    cursor: 'pointer',
    userSelect: 'none',
    transition: 'background 0.1s',
    color: 'var(--cth-ink-900)',
    textAlign: 'left'
  };

  return (
    <div
      onContextMenu={(e) => {
        e.preventDefault();
        setContextMenu({
          x: e.clientX,
          y: e.clientY,
          node: { rel: '', name: 'root', isDir: true, expanded: true }
        });
      }}
      style={{
        display: 'flex', flexDirection: 'column', height: '100%',
        background: 'var(--cth-cream-50)', position: 'relative'
      }}
    >
      {/* Action Bar */}
      <div style={{
        display: 'flex', alignItems: 'center', gap: 6,
        padding: '4px 8px', borderBottom: '1px solid var(--cth-ink-300)',
        background: 'var(--cth-cream-200)', flexShrink: 0
      }}>
        <button
          onClick={() => {
            const target = getTargetDir();
            setModal({ type: 'createFile', targetRel: target, nameInput: '' });
          }}
          title="New File"
          onMouseEnter={() => setHoveredBtn('newFile')}
          onMouseLeave={() => setHoveredBtn(null)}
          style={{
            ...actionButtonStyle,
            background: hoveredBtn === 'newFile' ? 'var(--cth-cream-300)' : 'transparent',
            boxShadow: hoveredBtn === 'newFile' ? 'inset 0 0 0 1px var(--cth-ink-200)' : 'none'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', position: 'relative' }}>
            <Icon name="code" size={0.9} style={{ color: 'var(--cth-ink-700)' }} />
            <span style={plusBadgeStyle}>+</span>
          </div>
        </button>
        <button
          onClick={() => {
            const target = getTargetDir();
            setModal({ type: 'createFolder', targetRel: target, nameInput: '' });
          }}
          title="New Folder"
          onMouseEnter={() => setHoveredBtn('newFolder')}
          onMouseLeave={() => setHoveredBtn(null)}
          style={{
            ...actionButtonStyle,
            background: hoveredBtn === 'newFolder' ? 'var(--cth-cream-300)' : 'transparent',
            boxShadow: hoveredBtn === 'newFolder' ? 'inset 0 0 0 1px var(--cth-ink-200)' : 'none'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', position: 'relative' }}>
            <Icon name="folder" size={0.9} style={{ color: 'var(--cth-ink-700)' }} />
            <span style={plusBadgeStyle}>+</span>
          </div>
        </button>
        <button
          onClick={handleRefresh}
          title="Refresh"
          onMouseEnter={() => setHoveredBtn('refresh')}
          onMouseLeave={() => setHoveredBtn(null)}
          style={{
            ...actionButtonStyle,
            background: hoveredBtn === 'refresh' ? 'var(--cth-cream-300)' : 'transparent',
            boxShadow: hoveredBtn === 'refresh' ? 'inset 0 0 0 1px var(--cth-ink-200)' : 'none'
          }}
        >
          <Icon name="refresh" size={0.9} style={{ color: 'var(--cth-ink-700)' }} />
        </button>
        <button
          onClick={handleCollapseAll}
          title="Collapse All"
          onMouseEnter={() => setHoveredBtn('collapse')}
          onMouseLeave={() => setHoveredBtn(null)}
          style={{
            ...actionButtonStyle,
            background: hoveredBtn === 'collapse' ? 'var(--cth-cream-300)' : 'transparent',
            boxShadow: hoveredBtn === 'collapse' ? 'inset 0 0 0 1px var(--cth-ink-200)' : 'none'
          }}
        >
          <Icon name="collapse" size={0.9} style={{ color: 'var(--cth-ink-700)' }} />
        </button>
      </div>

      {/* File List */}
      <div style={{ overflow: 'auto', flex: 1, paddingTop: 4 }}>
        {renderNode(tree, 0)}
      </div>

      {/* Context Menu */}
      {contextMenu && (
        <div style={{
          position: 'fixed',
          top: contextMenu.y,
          left: contextMenu.x,
          zIndex: 1000,
          background: 'var(--cth-cream-100)',
          border: '1px solid var(--cth-ink-900)',
          boxShadow: '3px 3px 0 var(--cth-ink-900)',
          padding: '4px 0',
          minWidth: 160,
          fontFamily: 'var(--cth-font-ui)',
          fontSize: 12
        }}>
          <div
            onClick={() => {
              const target = contextMenu.node.isDir ? contextMenu.node.rel : getParentDir(contextMenu.node.rel);
              setModal({ type: 'createFile', targetRel: target, nameInput: '' });
            }}
            onMouseEnter={() => setHoveredMenuItem('newFile')}
            onMouseLeave={() => setHoveredMenuItem(null)}
            style={{
              ...contextMenuItemStyle,
              background: hoveredMenuItem === 'newFile' ? 'var(--cth-cream-300)' : 'transparent'
            }}
          >New File...</div>
          <div
            onClick={() => {
              const target = contextMenu.node.isDir ? contextMenu.node.rel : getParentDir(contextMenu.node.rel);
              setModal({ type: 'createFolder', targetRel: target, nameInput: '' });
            }}
            onMouseEnter={() => setHoveredMenuItem('newFolder')}
            onMouseLeave={() => setHoveredMenuItem(null)}
            style={{
              ...contextMenuItemStyle,
              background: hoveredMenuItem === 'newFolder' ? 'var(--cth-cream-300)' : 'transparent'
            }}
          >New Folder...</div>
          <div
            onClick={() => {
              window.cth.reveal(root, contextMenu.node.rel).catch(err => alert(`Error: ${err}`));
            }}
            onMouseEnter={() => setHoveredMenuItem('reveal')}
            onMouseLeave={() => setHoveredMenuItem(null)}
            style={{
              ...contextMenuItemStyle,
              background: hoveredMenuItem === 'reveal' ? 'var(--cth-cream-300)' : 'transparent'
            }}
          >Reveal in Finder</div>
          <div
            onClick={() => {
              const absPath = root ? `${root}/${contextMenu.node.rel}` : contextMenu.node.rel;
              window.cth.openTerminalAt(absPath).catch(err => alert(`Error: ${err}`));
            }}
            onMouseEnter={() => setHoveredMenuItem('terminal')}
            onMouseLeave={() => setHoveredMenuItem(null)}
            style={{
              ...contextMenuItemStyle,
              background: hoveredMenuItem === 'terminal' ? 'var(--cth-cream-300)' : 'transparent'
            }}
          >Open in Integrated Terminal</div>
          <div style={{ height: 1, background: 'var(--cth-ink-200)', margin: '4px 0' }} />
          <div
            onClick={() => {
              setModal({ type: 'rename', targetRel: contextMenu.node.rel, nameInput: contextMenu.node.name });
            }}
            onMouseEnter={() => setHoveredMenuItem('rename')}
            onMouseLeave={() => setHoveredMenuItem(null)}
            style={{
              ...contextMenuItemStyle,
              background: hoveredMenuItem === 'rename' ? 'var(--cth-cream-300)' : 'transparent'
            }}
          >Rename...</div>
          <div
            onClick={() => {
              setModal({ type: 'delete', targetRel: contextMenu.node.rel });
            }}
            onMouseEnter={() => setHoveredMenuItem('delete')}
            onMouseLeave={() => setHoveredMenuItem(null)}
            style={{
              ...contextMenuItemStyle,
              color: 'var(--cth-coral)',
              background: hoveredMenuItem === 'delete' ? 'var(--cth-cream-300)' : 'transparent'
            }}
          >Delete</div>
        </div>
      )}

      {/* Modal Dialog */}
      {modal && (
        <div style={{
          position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
          background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center',
          zIndex: 100, padding: 12
        }}>
          <PixelPanel
            variant="dialog"
            title={
              modal.type === 'createFile' ? 'New File' :
              modal.type === 'createFolder' ? 'New Folder' :
              modal.type === 'rename' ? 'Rename' : 'Delete'
            }
            style={{ width: '100%', maxWidth: 280 }}
          >
            {modal.type !== 'delete' ? (
              <div>
                <div style={{ fontSize: 12, marginBottom: 6, color: 'var(--cth-ink-800)' }}>
                  {modal.type === 'rename' ? 'Enter new name:' : 'Enter name:'}
                </div>
                <input
                  type="text"
                  autoFocus
                  value={modal.nameInput || ''}
                  onChange={(e) => setModal(prev => prev ? { ...prev, nameInput: e.target.value } : null)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleModalConfirm();
                    if (e.key === 'Escape') setModal(null);
                  }}
                  style={{
                    width: '100%',
                    padding: '4px 6px',
                    fontSize: 12,
                    border: '1px solid var(--cth-ink-300)',
                    background: 'var(--cth-cream-50)',
                    fontFamily: 'var(--cth-font-ui)',
                    outline: 'none',
                    marginBottom: 12,
                    boxSizing: 'border-box',
                    color: 'var(--cth-ink-900)'
                  }}
                />
              </div>
            ) : (
              <div style={{ fontSize: 12, marginBottom: 12, color: 'var(--cth-ink-800)' }}>
                Are you sure you want to delete <strong style={{ wordBreak: 'break-all' }}>{modal.targetRel}</strong>?
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                onClick={() => setModal(null)}
                style={{
                  padding: '4px 8px', fontSize: 12, fontFamily: 'var(--cth-font-ui)',
                  background: 'transparent', border: '1px solid var(--cth-ink-300)', cursor: 'pointer',
                  color: 'var(--cth-ink-900)'
                }}
              >Cancel</button>
              <button
                onClick={handleModalConfirm}
                style={{
                  padding: '4px 8px', fontSize: 12, fontFamily: 'var(--cth-font-ui)',
                  background: modal.type === 'delete' ? 'var(--cth-coral)' : 'var(--cth-mint-light, #c3f2d2)',
                  border: '1px solid var(--cth-ink-900)', cursor: 'pointer',
                  color: 'var(--cth-ink-900)'
                }}
              >Confirm</button>
            </div>
          </PixelPanel>
        </div>
      )}
    </div>
  );
}
