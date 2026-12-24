import { type CSSProperties, Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, Ellipsis, GitBranch, Pencil, Plus, Trash2, X } from "lucide-react";
import { useWorkbenchStore } from "../../../state/workbench-store";
import { Modal } from "./Modal";
import { AgentMenu, type MenuAnchor } from "./AgentMenu";
import { chatDateLabel } from "../agent-chat-dates";

type Chat = { id: string; updated: number; title: string; threadName?: string };
type Request = Parameters<typeof window.desktop.personalAgent>[0];

type ChatListProps = {
  chats: Chat[]; current?: string; busy: boolean; run(request: Request): Promise<boolean>;
};

export function ChatList({collapsed, ...props}: ChatListProps & {collapsed: boolean}) {
  const width = useWorkbenchStore(s => s.chatListWidth ?? s.sidebarWidth);
  const drawer = useRef<HTMLDivElement>(null);
  const [present, setPresent] = useState(!collapsed);
  useLayoutEffect(() => {
    if (!collapsed) {
      setPresent(true);
      return;
    }
    // Keep the rows until the exit finishes, including an interrupted opening.
    const transition = drawer.current?.getAnimations()[0];
    if (!transition) {
      setPresent(false);
      return;
    }
    let cancelled = false;
    void transition.finished.finally(() => {
      if (!cancelled) setPresent(false);
    }).catch(() => { /* Reversing a CSS transition cancels it. */ });
    return () => { cancelled = true; };
  }, [collapsed]);

  return <div ref={drawer} className="agent-drawer" inert={collapsed} style={{"--drawer-preferred": `${width + 5}px`} as CSSProperties}>
    {(!collapsed || present) && <ChatListContents {...props} width={width}/>}
  </div>;
}

function ChatListContents({chats, current, busy, run, width}: ChatListProps & {width: number}) {
  const resize = useWorkbenchStore(s => s.setChatListWidth);
  const [menu, setMenu] = useState<(MenuAnchor & { chat: Chat })>();
  const [rename, setRename] = useState<Chat>();
  const [remove, setRemove] = useState<Chat>();
  const [failed, setFailed] = useState(false);
  const selected = useRef<HTMLButtonElement>(null);
  const drag = useRef(0);
  const [today, setToday] = useState(() => new Date());
  useEffect(() => {
    const refresh = () => setToday(new Date());
    const midnight = new Date(today);
    midnight.setHours(24, 0, 0, 0);
    const timer = window.setTimeout(refresh, midnight.getTime() - Date.now());
    window.addEventListener("focus", refresh);
    return () => { window.clearTimeout(timer); window.removeEventListener("focus", refresh); };
  }, [today]);
  const labels = chats.map(chat => chatDateLabel(chat.updated, today));
  useEffect(() => { selected.current?.scrollIntoView({block:"nearest"}); }, [current, chats[0]?.id]);
  function open(chat: Chat, opener: HTMLElement, x?: number, y?: number) {
    const bounds = opener.getBoundingClientRect();
    setMenu({chat, opener, x:x ?? bounds.left, y:y ?? bounds.bottom});
  }
  return <>
    <div className="agent-divider no-drag" role="separator" aria-label="Resize chats" tabIndex={0}
      aria-orientation="vertical" aria-valuemin={184} aria-valuemax={340} aria-valuenow={width}
      onPointerDown={e => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = e.currentTarget.nextElementSibling!.getBoundingClientRect().width + e.clientX;
      }}
      onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(drag.current - e.clientX); }}
      onDoubleClick={() => resize(null)}
      onKeyDown={e => {
        if (!["Enter","Home","End","ArrowLeft","ArrowRight"].includes(e.key)) return;
        e.preventDefault();
        resize(e.key === "Enter" ? null : e.key === "Home" ? 184 : e.key === "End" ? 340 : width + (e.key === "ArrowLeft" ? 24 : -24));
      }}/>
    <nav className="agent-list no-drag" aria-label="Chats">
      <button type="button" className="button agent-new" disabled={busy}
        onClick={() => { setRename(undefined); void run({action:"reset"}); }}><Plus size={15}/>New chat</button>
      <div className="agent-rows">
        {chats.map((chat, index) => <Fragment key={chat.id}>
          {labels[index] !== labels[index - 1] && <h2 className="agent-date">{labels[index]}</h2>}
          {rename?.id === chat.id ?
          <form className="agent-edit" onSubmit={async e => {
            e.preventDefault();
            if (!busy && rename.title.trim() && await run({action:"rename", id:rename.id, title:rename.title})) setRename(undefined);
          }} onKeyDown={e => { if (e.key === "Escape") setRename(undefined); }}>
            <input aria-label="Chat name" autoFocus onFocus={e => e.target.select()} maxLength={100}
              value={rename.title} disabled={busy} onChange={e => setRename({...rename, title:e.target.value})}/>
            <button type="submit" className="icon-button" aria-label="Save name" disabled={busy || !rename.title.trim()}><Check size={15}/></button>
            <button type="button" className="icon-button" aria-label="Cancel rename" disabled={busy} onClick={() => setRename(undefined)}><X size={15}/></button>
          </form> :
          <div className="agent-row" onContextMenu={e => {
            e.preventDefault();
            if (!busy) open(chat, e.currentTarget.querySelector("button")!, e.clientX, e.clientY);
          }}>
            <button type="button" className="agent-name" ref={chat.id === current ? selected : undefined}
              aria-current={chat.id === current ? "page" : undefined} title={chat.threadName ? `${chat.title}\nWork Thread · ${chat.threadName}` : chat.title} disabled={busy}
              onClick={() => { setRename(undefined); if (chat.id !== current) void run({action:"resume", id:chat.id}); }}>
              <span>{chat.title}</span>
              {chat.threadName && <small><GitBranch size={12} aria-hidden="true"/>Work Thread · {chat.threadName}</small>}
            </button>
            <button className="icon-button" type="button" disabled={busy} aria-label={`Actions for ${chat.title}`} aria-haspopup="menu"
              onClick={e => open(chat, e.currentTarget)}><Ellipsis size={15}/></button>
          </div>}
        </Fragment>)}
      </div>
      {menu && <AgentMenu anchor={menu} close={() => setMenu(undefined)}>
        <button role="menuitem" onClick={() => { setRename(menu.chat); setMenu(undefined); }}><Pencil size={14}/>Rename</button>
        <button role="menuitem" className="danger" onClick={() => {
          setFailed(false); setRemove(menu.chat); setMenu(undefined);
        }}><Trash2 size={14}/>Delete…</button>
      </AgentMenu>}
      {remove && <Modal open title="Delete chat?" busy={busy} onClose={() => setRemove(undefined)}
        footer={<>
          <button className="button" type="button" disabled={busy} onClick={() => setRemove(undefined)}>Cancel</button>
          <button className="button danger-button" type="button" disabled={busy} onClick={async () => {
            if (await run({action:"delete", id:remove.id})) setRemove(undefined);
            else setFailed(true);
          }}>Delete</button>
        </>}>
        <p style={{overflowWrap:"anywhere"}}>“{remove.title}” will be removed from SuperThread. Codex history, work threads and todos will be kept.</p>
        {failed && <p role="alert">Could not delete the chat. Try again.</p>}
      </Modal>}
    </nav>
  </>;
}
