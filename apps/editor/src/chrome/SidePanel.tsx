import { lazy, Suspense, useState, type ComponentType } from 'react';
import { useEditor } from '../editor/Editor';
import { useUI } from '../editor/hooks';
import type { PanelId } from '../editor/state';
import { Icon } from '../ui/icons';

const PANELS: Partial<Record<Exclude<PanelId, null>, { title: string; C: ComponentType }>> = {
  ai: { title: 'Assistant', C: lazy(() => import('../ai/AgentPanel')) },
  templates: { title: 'Templates', C: lazy(() => import('../panels/TemplatesPanel')) },
  elements: { title: 'Elements', C: lazy(() => import('../panels/ElementsPanel')) },
  text: { title: 'Text', C: lazy(() => import('../panels/TextPanel')) },
  photos: { title: 'Photos', C: lazy(() => import('../panels/PhotosPanel')) },
  uploads: { title: 'Uploads', C: lazy(() => import('../panels/UploadsPanel')) },
  draw: { title: 'Draw', C: lazy(() => import('../panels/DrawPanel')) },
  audio: { title: 'Audio', C: lazy(() => import('../panels/AudioPanel')) },
  styles: { title: 'Styles', C: lazy(() => import('../panels/StylesPanel')) },
  check: { title: 'Check the design', C: lazy(() => import('../panels/CheckPanel')) },
  brand: { title: 'Brand kit', C: lazy(() => import('../panels/BrandPanel')) },
  layers: { title: 'Layers', C: lazy(() => import('../panels/LayersPanel')) },
  apps: { title: 'Tools', C: lazy(() => import('../panels/ToolsPanel')) },
  font: { title: 'Font', C: lazy(() => import('../panels/FontPanel')) },
  color: { title: 'Colour', C: lazy(() => import('../panels/ColorPanel')) },
  effects: { title: 'Effects', C: lazy(() => import('../panels/EffectsPanel')) },
  adjust: { title: 'Edit photo', C: lazy(() => import('../panels/AdjustPanel')) },
  animate: { title: 'Animate', C: lazy(() => import('../panels/AnimatePanel')) },
  position: { title: 'Position', C: lazy(() => import('../panels/PositionPanel')) },
  chart: { title: 'Chart data', C: lazy(() => import('../panels/ChartPanel')) },
  table: { title: 'Table', C: lazy(() => import('../panels/TablePanel')) },
  background: { title: 'Page background', C: lazy(() => import('../panels/BackgroundPanel')) },
  resize: { title: 'Resize', C: lazy(() => import('../panels/ResizePanel')) },
  bulk: { title: 'Bulk create', C: lazy(() => import('../panels/BulkPanel')) },
  history: { title: 'Version history', C: lazy(() => import('../panels/HistoryPanel')) },
  comments: { title: 'Comments', C: lazy(() => import('../panels/CommentsPanel')) },
};

export function SidePanel() {
  const editor = useEditor();
  const panel = useUI((s) => s.panel);
  const entry = panel ? PANELS[panel] : null;
  const [sheetHeight, setSheetHeight] = useState<number | null>(null);
  const ai = panel === 'ai';

  // On a phone the chat is a sheet. Dragging the grip changes how much of the
  // screen it takes, so it can sit short over the design or open up for a
  // long conversation.
  function startDrag(event: React.PointerEvent<HTMLDivElement>) {
    const holder = event.currentTarget.parentElement;
    const startY = event.clientY;
    const startHeight = holder?.getBoundingClientRect().height ?? 0;
    const move = (moveEvent: PointerEvent) => {
      const min = window.innerHeight * 0.32;
      const max = window.innerHeight * 0.86;
      const next = Math.min(max, Math.max(min, startHeight - (moveEvent.clientY - startY)));
      setSheetHeight(next);
    };
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  }

  return (
    <aside
      className={`panel ${entry ? 'is-open' : ''} ${ai ? 'is-ai' : ''}`}
      aria-label={entry?.title}
      style={ai && sheetHeight ? ({ ['--ai-sheet-h' as string]: `${sheetHeight}px` } as React.CSSProperties) : undefined}
    >
      {ai ? <div className="panel-grip" onPointerDown={startDrag} role="separator" aria-label="Resize the chat" /> : null}
      {entry ? (
        <div className="panel-inner">
          <div className="panel-head">
            <h2>{entry.title}</h2>
            <button className="icon-btn" title="Close panel" onClick={() => editor.closePanel()}>
              <Icon name="close" />
            </button>
          </div>
          <div className={`panel-body${ai ? ' is-ai' : ''}`}>
            <Suspense fallback={<div className="hint">Loading</div>}>
              <entry.C key={panel} />
            </Suspense>
          </div>
        </div>
      ) : null}
    </aside>
  );
}
