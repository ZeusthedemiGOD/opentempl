import { useEffect, useMemo, useRef, useState } from 'react';
import { designerMessages, type AgentImage } from './agent';
import { cloudSession, cloudReady } from '../cloud/session';
import { archiveCloudTurn } from '../cloud/chat';
import { activeThreadId, appendMessage, createThread, deleteThread, ensureThread, listThreads, onThreadsChange, setActiveThread, type ChatThread } from './chatStore';
import { isVisionModel, sortModels, type NvidiaModel } from './models';
import { listNvidiaModels, nvidiaProvider, nvidiaStatus } from './nvidia';
import { describeOp, parseAgentResult } from './provider';
import { applyPlan, preparePlan, sceneFromSnapshot, type PreparedPlan } from './scene';
import { getAgentSettings, MODEL_SUGGESTIONS, saveAgentSettings } from './settings';
import { blobToDataUrl, pageSnapshotDataUrl } from './vision';
import type { ChatMessage } from './types';
import { useEditor } from '../editor/Editor';
import { useDoc } from '../editor/hooks';
import { Icon } from '../ui/icons';
import { Popover } from '../ui/Popover';

interface Attachment {
  id: string;
  name: string;
  dataUrl: string;
}

const SUGGESTIONS = ['Make this more modern', 'Improve the visual hierarchy', 'Balance the layout'];
const MAX_ATTACHMENTS = 4;
const MAX_ATTACHMENT_BYTES = 4 * 1024 * 1024;

export default function AgentPanel() {
  const editor = useEditor();
  const snapshot = useDoc((state) => state);
  const [settings, setSettings] = useState(getAgentSettings);
  const [request, setRequest] = useState('');
  const [plan, setPlan] = useState<PreparedPlan | null>(null);
  const [planReply, setPlanReply] = useState('');
  const [busy, setBusy] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [serverKey, setServerKey] = useState(false);
  const [cloud, setCloud] = useState(false);
  const [catalog, setCatalog] = useState<NvidiaModel[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState('');
  const [visionOnly, setVisionOnly] = useState(false);
  const [customModel, setCustomModel] = useState(false);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [threads, setThreads] = useState<ChatThread[]>([]);
  const [threadId, setThreadId] = useState<string | null>(null);
  const [modelAnchor, setModelAnchor] = useState<DOMRect | null>(null);
  const [modelQuery, setModelQuery] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const turnEndRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    saveAgentSettings(settings);
  }, [settings]);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    cloudSession()
      .then((session) => setCloud(cloudReady(session)))
      .catch(() => setCloud(false));
    const timer = setTimeout(() => {
      nvidiaStatus(settings.key, controller.signal)
        .then((status) => {
          setConfigured(status.configured);
          setServerKey(status.server);
          if (status.configured && status.defaultModel) setSettings((current) => (current.model ? current : { ...current, model: status.defaultModel }));
        })
        .catch(() => setConfigured(!!settings.key.trim()));
      setModelsLoading(true);
      listNvidiaModels(settings.key, controller.signal)
        .then((models) => {
          setCatalog(models);
          setModelsError('');
        })
        .catch((cause) => {
          if ((cause as Error).name !== 'AbortError') setModelsError((cause as Error).message || 'The model list could not be loaded.');
        })
        .finally(() => setModelsLoading(false));
    }, 400);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [settings.key]);

  useEffect(() => {
    const doc = editor.doc;
    const refresh = () => {
      setThreads(listThreads(doc));
      setThreadId(activeThreadId(doc));
    };
    refresh();
    return onThreadsChange(doc, refresh);
  }, [editor.doc]);

  const selected = useMemo(() => {
    const scene = sceneFromSnapshot(snapshot);
    const byReal = new Map([...scene.elementIds].map(([stable, real]) => [real, stable]));
    return editor.state.selection.map((id) => byReal.get(id)).filter((id): id is string => !!id);
  }, [snapshot, editor.state.selection]);

  const known = catalog.some((model) => model.id === settings.model);
  const vision = catalog.find((model) => model.id === settings.model)?.vision ?? isVisionModel(settings.model);
  const chatModels = useMemo(() => catalog.filter((model) => model.chat), [catalog]);
  const models = useMemo(() => {
    const list = chatModels.length ? chatModels : MODEL_SUGGESTIONS.map((id) => ({ id, vision: isVisionModel(id), chat: true }));
    return sortModels(visionOnly ? list.filter((model) => model.vision) : list);
  }, [chatModels, visionOnly]);
  const visionCount = chatModels.filter((model) => model.vision).length;
  const thread = threads.find((item) => item.id === threadId) ?? null;
  const turns = thread?.messages ?? [];

  const shownModels = useMemo(() => {
    const query = modelQuery.trim().toLowerCase();
    if (!query) return models;
    return models.filter((model) => model.id.toLowerCase().includes(query));
  }, [models, modelQuery]);

  const statusLabel = configured === null ? 'Checking' : configured ? (serverKey ? 'Server key' : 'Connected') : 'No key';

  useEffect(() => {
    if (!customModel || !catalog.length) return;
    if (catalog.some((model) => model.id === settings.model)) setCustomModel(false);
  }, [catalog, customModel, settings.model]);

  useEffect(() => {
    if (!turns.length) return;
    const end = turnEndRef.current;
    if (!end) return;
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    end.scrollIntoView({ block: 'end', behavior: calm ? 'auto' : 'smooth' });
  }, [turns.length, threadId]);

  // The composer grows with the text instead of hiding it, then scrolls itself.
  useEffect(() => {
    const box = composerRef.current;
    if (!box) return;
    box.style.height = 'auto';
    box.style.height = `${Math.min(box.scrollHeight, 160)}px`;
  }, [request]);

  async function addFiles(files: File[]) {
    const images = files.filter((file) => file.type.startsWith('image/'));
    if (!images.length) return;
    const added: Attachment[] = [];
    for (const file of images) {
      if (file.size > MAX_ATTACHMENT_BYTES) {
        setError(`${file.name} is larger than 4 MB.`);
        continue;
      }
      added.push({ id: `${Date.now()}-${file.name}-${added.length}`, name: file.name, dataUrl: await blobToDataUrl(file) });
    }
    if (!added.length) return;
    setAttachments((current) => [...current, ...added].slice(0, MAX_ATTACHMENTS));
    setError('');
  }

  async function send(text = request) {
    const prompt = text.trim();
    if (!prompt || busy || !configured || !settings.model.trim()) return;
    setBusy(true);
    setError('');
    setNotice('');
    setPlan(null);
    setPlanReply('');
    const controller = new AbortController();
    abortRef.current = controller;
    const doc = editor.doc;
    const current = ensureThread(doc, settings.model.trim());
    const history: ChatMessage[] = current.messages.map((message) => ({ role: message.role, content: message.text }));
    appendMessage(doc, current.id, {
      id: `${Date.now()}-user`,
      role: 'user',
      text: prompt,
      model: settings.model.trim(),
      at: Date.now(),
      images: attachments.length ? attachments.map((attachment) => attachment.name) : undefined,
    });
    void archiveCloudTurn(snapshot.meta.id, current.id, 'user', prompt).catch(() => {});
    try {
      const scene = sceneFromSnapshot(snapshot);
      const images: AgentImage[] = [];
      if (vision && settings.sendPage) {
        const dataUrl = await pageSnapshotDataUrl(doc, snapshot, editor.state.activePageId);
        if (dataUrl) images.push({ dataUrl, label: 'Current page' });
      }
      if (vision) {
        for (const attachment of attachments) images.push({ dataUrl: attachment.dataUrl, label: attachment.name });
      } else if (attachments.length) {
        setNotice('This model takes text only, so the attached images were left out. Pick an image + text model to send pictures.');
      }
      const messages = designerMessages(scene, prompt, selected, history, images);
      const raw = await nvidiaProvider.chat({ apiKey: settings.key.trim() || undefined, model: settings.model.trim(), messages, designId: snapshot.meta.id, signal: controller.signal });
      const result = parseAgentResult(raw);
      appendMessage(doc, current.id, {
        id: `${Date.now()}-assistant`,
        role: 'assistant',
        text: result.reply,
        model: settings.model.trim(),
        at: Date.now(),
        ops: result.ops.length ? result.ops : undefined,
      });
      void archiveCloudTurn(snapshot.meta.id, current.id, 'assistant', result.reply, result.ops.length ? result.ops : undefined).catch(() => {});
      setRequest('');
      setAttachments([]);
      if (result.ops.length) {
        const prepared = await preparePlan(snapshot, result.ops);
        setPlan(prepared);
        setPlanReply(result.reply);
      }
    } catch (cause) {
      if ((cause as Error).name !== 'AbortError') {
        setError((cause as Error).message || 'The designer could not finish this request.');
      }
    } finally {
      abortRef.current = null;
      setBusy(false);
    }
  }

  async function apply() {
    if (!plan || applying) return;
    setApplying(true);
    setError('');
    try {
      const applied = await applyPlan(editor, plan);
      const count = plan.ops.length;
      const active = ensureThread(editor.doc, settings.model.trim());
      appendMessage(editor.doc, active.id, { id: `${Date.now()}-applied`, role: 'assistant', text: `Applied ${count} ${count === 1 ? 'edit' : 'edits'} to the design.`, at: Date.now() });
      setPlan(null);
      setPlanReply('');
      editor.toast(applied.missingImages.length ? 'Design updated. Some images could not be loaded.' : 'Design updated');
    } catch (cause) {
      setError((cause as Error).message || 'The edits could not be applied.');
    } finally {
      setApplying(false);
    }
  }

  function pickModel(id: string) {
    setCustomModel(!known && id === settings.model);
    setSettings((current) => ({ ...current, model: id }));
    setModelAnchor(null);
    setModelQuery('');
  }

  return (
    <div className="ai-panel">
      <div className="ai-aurora" aria-hidden="true" />

      <header className="ai-glass ai-head">
        <span className="ai-orb">
          <Icon name="sparkle" size={18} />
        </span>
        <div className="ai-head-text">
          <h3>AI designer</h3>
          <p>Describe a change. Get editable layout, type and colour edits.</p>
        </div>
        <button
          className={`ai-pill${configured ? ' is-on' : configured === false ? ' is-off' : ''}`}
          onClick={() => setSettingsOpen((open) => !open)}
          title="NVIDIA connection and model options"
        >
          <span className="ai-dot" />
          {statusLabel}
        </button>
      </header>

      <div className="ai-glass ai-modelbar">
        <button
          className="ai-model-btn"
          onClick={(event) => setModelAnchor((event.currentTarget as HTMLElement).getBoundingClientRect())}
          title="Choose the model"
        >
          <span className="ai-model-spark">
            <Icon name="sparkle" size={12} />
          </span>
          <span className="ai-model-name">{settings.model || 'Pick a model'}</span>
          {vision ? <span className="ai-badge">vision</span> : null}
          <Icon name="chevron-down" size={12} />
        </button>
        {selected.length ? <span className="ai-badge ai-badge-soft">{selected.length} selected</span> : null}
      </div>

      {threads.length ? (
        <div className="ai-chips">
          {threads.map((item) => (
            <button
              key={item.id}
              className={`ai-chip${item.id === threadId ? ' is-on' : ''}`}
              onClick={() => setActiveThread(editor.doc, item.id)}
              title={item.title}
            >
              {item.title}
            </button>
          ))}
          <button className="ai-chip ai-chip-icon" title="Start a new chat" onClick={() => createThread(editor.doc, settings.model.trim())}>
            <Icon name="plus" size={12} />
          </button>
          {thread ? (
            <button className="ai-chip ai-chip-icon" title="Delete this chat" onClick={() => deleteThread(editor.doc, thread.id)}>
              <Icon name="trash" size={12} />
            </button>
          ) : null}
        </div>
      ) : null}

      {modelAnchor ? (
        <Popover anchor={modelAnchor} onClose={() => setModelAnchor(null)} className="popover ai-model-pop">
          <div className="ai-pop-search">
            <Icon name="search" size={13} />
            <input
              autoFocus
              value={modelQuery}
              placeholder="Search models"
              onChange={(event) => setModelQuery(event.target.value)}
              onKeyDown={(event) => event.stopPropagation()}
            />
          </div>
          <div className="ai-pop-list">
            {shownModels.map((model) => (
              <button
                key={model.id}
                className={`ai-pop-row${model.id === settings.model ? ' is-on' : ''}`}
                onClick={() => pickModel(model.id)}
              >
                <span className="ai-pop-name">{model.id}</span>
                {model.vision ? <span className="ai-badge ai-badge-soft">image + text</span> : null}
                {model.id === settings.model ? <Icon name="check" size={13} /> : null}
              </button>
            ))}
            {!shownModels.length ? <p className="ai-pop-empty">No model matches that.</p> : null}
          </div>
          <button
            className="ai-pop-custom"
            onClick={() => {
              setCustomModel(true);
              setModelAnchor(null);
              setSettingsOpen(true);
            }}
          >
            <Icon name="plus" size={12} /> Use another model id
          </button>
        </Popover>
      ) : null}

      <div className="ai-scroll">
      {configured === false ? (
        <div className="ai-error">NVIDIA is not configured. Paste a key below, or set NVIDIA_API_KEY in .env.</div>
      ) : null}

      {settingsOpen ? (
        <section className="ai-glass ai-sheet">
          <div className="ai-sheet-head">
            <span className="ai-label">Connection</span>
            <button className="ai-x" onClick={() => setSettingsOpen(false)} title="Close">
              <Icon name="close" size={12} />
            </button>
          </div>

          {cloud ? null : (
            <label className="ai-field">
              <span>API key</span>
              <input
                type="password"
                autoComplete="off"
                value={settings.key}
                placeholder={serverKey ? 'Using the server key' : 'nvapi-...'}
                onChange={(event) => setSettings((current) => ({ ...current, key: event.target.value }))}
              />
            </label>
          )}

          <div className="ai-model-block">
            <div className="ai-model-head">
              <span className="ai-label">Model</span>
              <span className="ai-model-status">{modelsLoading ? 'Loading models' : catalog.length ? `${chatModels.length} chat models · ${visionCount} take images` : 'No list yet'}</span>
            </div>
            {!catalog.length || !known || customModel ? (
              <input
                list="ai-model-options"
                value={settings.model}
                placeholder="model id"
                onChange={(event) => {
                  setCustomModel(true);
                  setSettings((current) => ({ ...current, model: event.target.value }));
                }}
              />
            ) : null}
            <datalist id="ai-model-options">
              {MODEL_SUGGESTIONS.map((model) => (
                <option key={model} value={model} />
              ))}
            </datalist>
            <label className="ai-check">
              <input type="checkbox" checked={visionOnly} onChange={(event) => setVisionOnly(event.target.checked)} disabled={!catalog.length} />
              <span>Only show models that take images</span>
            </label>
            <label className="ai-check">
              <input type="checkbox" checked={settings.sendPage} onChange={(event) => setSettings((current) => ({ ...current, sendPage: event.target.checked }))} disabled={!vision} />
              <span>Send the current page with each request</span>
            </label>
            {modelsError ? <p className="ai-model-error">{modelsError}</p> : null}
          </div>

          <p className="hint">
            {cloud
              ? 'Signed in to your backend. The NVIDIA key is stored there as a secret and never reaches this browser.'
              : settings.key.trim()
                ? 'This key stays in this browser tab and is sent with each request. Leave it empty to use the server key from .env.'
                : 'The server key from .env is used. The editor never sees it.'}
          </p>
        </section>
      ) : null}

      {turns.length ? (
        <div className="ai-turns">
          {turns.map((turn) => (
            <div key={turn.id} className={`ai-turn is-${turn.role}`}>
              <div className="ai-turn-head">
                <span className="ai-avatar">{turn.role === 'user' ? 'You' : <Icon name="sparkle" size={11} />}</span>
                <span className="ai-turn-label">{turn.role === 'user' ? 'You' : 'Designer'}</span>
                {turn.model ? <span className="ai-turn-model">{turn.model}</span> : null}
                {turn.at ? <span className="ai-turn-time">{new Date(turn.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span> : null}
              </div>
              <p>{turn.text}</p>
              {turn.images?.length ? (
                <div className="ai-turn-images">
                  {turn.images.map((name) => (
                    <span key={name} className="ai-turn-image">
                      {name}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          ))}
          <div ref={turnEndRef} />
        </div>
      ) : (
        <div className="ai-suggestions">
          <span className="label">Try a direction</span>
          <div>
            {SUGGESTIONS.map((suggestion) => (
              <button key={suggestion} disabled={busy || !configured || !settings.model} onClick={() => send(suggestion)}>
                <Icon name="wand" size={12} />
                {suggestion}
              </button>
            ))}
          </div>
        </div>
      )}

      {plan ? (
        <div className="ai-glass ai-plan">
          <div className="ai-plan-head">
            <span className="ai-plan-icon">
              <Icon name="check" size={15} />
            </span>
            <div>
              <strong>Edit preview</strong>
              <p>{planReply}</p>
            </div>
          </div>
          <ul>
            {plan.ops.map((op, index) => (
              <li key={`${op.op}-${index}`}>{describeOp(op)}</li>
            ))}
          </ul>
          <div className="ai-plan-actions">
            <button className="btn btn-primary btn-sm" disabled={applying} onClick={apply}>
              {applying ? 'Applying' : `Apply ${plan.ops.length} ${plan.ops.length === 1 ? 'edit' : 'edits'}`}
            </button>
            <button className="btn btn-outline btn-sm" disabled={applying} onClick={() => setPlan(null)}>
              Discard
            </button>
          </div>
        </div>
      ) : null}

      {notice ? <div className="ai-notice">{notice}</div> : null}
      {error ? <div className="ai-error">{error}</div> : null}
        <p className="ai-footnote">
          {vision ? 'Images and the current page are sent with your request.' : 'This model takes text only. Pick a model marked image + text to send pictures.'}
        </p>
      </div>

      {attachments.length ? (
        <div className="ai-attachments">
          {attachments.map((attachment) => (
            <span key={attachment.id} className="ai-attachment">
              <img src={attachment.dataUrl} alt={attachment.name} />
              <button
                onClick={() => setAttachments((current) => current.filter((item) => item.id !== attachment.id))}
                aria-label={`Remove ${attachment.name}`}
              >
                <Icon name="close" size={11} />
              </button>
            </span>
          ))}
        </div>
      ) : null}

      <div
        className="ai-glass ai-composer"
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          const files = Array.from(event.dataTransfer.files);
          if (files.length) void addFiles(files);
        }}
      >
        <textarea
          ref={composerRef}
          value={request}
          placeholder={configured ? 'Make the headline bolder and balance the composition' : 'Configure NVIDIA_API_KEY to start designing'}
          disabled={busy}
          onChange={(event) => setRequest(event.target.value)}
          onPaste={(event) => {
            const files = Array.from(event.clipboardData.files);
            if (files.length) {
              event.preventDefault();
              void addFiles(files);
            }
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              void send();
            }
          }}
        />
        <div className="ai-composer-side">
          <button className="ai-attach" title="Attach an image" disabled={busy} onClick={() => fileRef.current?.click()}>
            <Icon name="nav-photos" size={14} />
          </button>
          <button
            className="ai-send"
            title="Send"
            disabled={busy || !request.trim() || !configured || !settings.model}
            onClick={() => void send()}
          >
            {busy ? <span className="ai-spin" /> : <Icon name="arrow" size={15} />}
          </button>
        </div>
      </div>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          if (files.length) void addFiles(files);
          event.target.value = '';
        }}
      />
    </div>
  );
}
