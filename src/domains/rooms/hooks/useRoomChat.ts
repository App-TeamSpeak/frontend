import { playCallSound } from '../sounds/callSounds';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type UIEvent } from 'react';
import type { Socket } from 'socket.io-client';
import { firebaseAuth } from '../../../firebase';
import { api, type Message } from '../../../services/api';
import type { LiveRoomMessage } from '../model/chatMessage';
import { appendLiveMessage, formatMessageAuthor, mergeHistoryPage, messageAvatarTone, normalizeHistoryResult } from '../../../utils/chatHistory';
import { isNearBottom } from '../../../utils/chatScroll';

export type RoomMessage = {
  id: string;
  authorId: string;
  sender: string;
  initials: string;
  avatarTone: 0 | 1 | 2 | 3;
  time: string;
  createdAt: string;
  text: string;
};

type PendingScrollAction =
  | { type: 'preserve-prepend'; scrollHeight: number; scrollTop: number }
  | { type: 'to-bottom' }
  | null;

function fromMessage(message: Message, currentUserId?: string): RoomMessage {
  const { sender, initials } = formatMessageAuthor(message, currentUserId);
  return {
    id: message.id,
    authorId: message.authorId ?? '',
    sender,
    initials,
    avatarTone: messageAvatarTone(message, currentUserId),
    time: new Date(message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    createdAt: message.createdAt,
    text: message.text,
  };
}

export function useRoomChat(roomId: string, currentUserId: string | undefined, footer: { notice: string; realtime: string }, getSocket: () => Socket | null, visible = true) {
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const [messages, setMessages] = useState<RoomMessage[]>([]);
  const [historyStatus, setHistoryStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [historyError, setHistoryError] = useState('');
  const [catchupStatus, setCatchupStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [announcement, setAnnouncement] = useState('');
  const [draft, setDraft] = useState('');
  const [chatError, setChatError] = useState('');
  const [sendingCount, setSendingCount] = useState(0);
  const initialHistoryStarted = useRef(false);
  const olderPending = useRef(false);
  const historyAbort = useRef<AbortController | null>(null);
  const historyGeneration = useRef(0);
  const catchupAbort = useRef<AbortController | null>(null);
  const catchupGeneration = useRef(0);
  const catchupBaseline = useRef<Set<string> | null>(null);
  const messagesListRef = useRef<HTMLDivElement>(null);
  const loadMoreRef = useRef<HTMLButtonElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef<'messages' | 'older' | null>(null);
  const pendingScrollAction = useRef<PendingScrollAction>(null);
  const seenMessageIds = useRef(new Set<string>());
  const userScrolledUp = useRef(false);
  const ownSendPendingCount = useRef(0);
  const sendingCountRef = useRef(0);
  const sendSequence = useRef(0);
  const failedSendId = useRef<number | null>(null);
  const inFlightSends = useRef(new Map<number, string>());
  const chatErrorCooldown = useRef(false);
  const previousFooterState = useRef<{ chatError: string; notice: string; realtime: string } | null>(null);
  const mounted = useRef(true);

  const loadInitialHistory = useCallback((fromRetry = false) => {
    if (initialHistoryStarted.current && !fromRetry) return;
    initialHistoryStarted.current = true;
    if (fromRetry && document.activeElement === retryRef.current) messagesListRef.current?.focus();
    historyAbort.current?.abort();
    const controller = new AbortController();
    historyAbort.current = controller;
    const generation = ++historyGeneration.current;
    const identity = firebaseAuth.currentUser;
    setHistoryStatus('loading');
    setHistoryError('');
    void api.listMessages(roomId, { signal: controller.signal }).then(raw => {
      if (!mounted.current || generation !== historyGeneration.current || firebaseAuth.currentUser !== identity) return;
      const page = normalizeHistoryResult(raw);
      const mapped = page.messages.map(message => fromMessage(message, currentUserId));
      for (const item of mapped) seenMessageIds.current.add(item.id);
      const container = messagesListRef.current;
      const snapshot = container ? { scrollHeight: container.scrollHeight, scrollTop: container.scrollTop } : null;
      if (userScrolledUp.current && snapshot && snapshot.scrollHeight > 0) {
        pendingScrollAction.current = { type: 'preserve-prepend', ...snapshot };
      } else if (mapped.length > 0 && !userScrolledUp.current) {
        pendingScrollAction.current = { type: 'to-bottom' };
      }
      setMessages(current => mergeHistoryPage(current, mapped, 'initial'));
      setNextCursor(page.nextCursor);
      setHistoryStatus('ready');
    }).catch(() => {
      if (controller.signal.aborted || !mounted.current || generation !== historyGeneration.current || firebaseAuth.currentUser !== identity) return;
      setHistoryStatus('error');
      setHistoryError('No pudimos cargar el historial de mensajes.');
    });
  }, [currentUserId, roomId]);

  const loadOlderMessages = useCallback(async (fromRetry = false) => {
    if (olderPending.current || !nextCursor) return;
    const hadLoadMoreFocus = document.activeElement === loadMoreRef.current;
    if ((fromRetry && document.activeElement === retryRef.current) || hadLoadMoreFocus) messagesListRef.current?.focus();
    const controller = new AbortController();
    historyAbort.current = controller;
    const generation = historyGeneration.current;
    const identity = firebaseAuth.currentUser;
    const cursor = nextCursor;
    olderPending.current = true;
    setLoadingOlder(true);
    setHistoryError('');
    try {
      const raw = await api.listMessages(roomId, { cursor, signal: controller.signal });
      if (!mounted.current || generation !== historyGeneration.current || firebaseAuth.currentUser !== identity) return;
      const page = normalizeHistoryResult(raw);
      const mapped = page.messages.map(message => fromMessage(message, currentUserId));
      for (const item of mapped) seenMessageIds.current.add(item.id);
      const container = messagesListRef.current;
      const snapshot = container ? { scrollHeight: container.scrollHeight, scrollTop: container.scrollTop } : null;
      if (hadLoadMoreFocus) restoreFocus.current = page.nextCursor ? 'older' : 'messages';
      if (snapshot && pendingScrollAction.current?.type !== 'to-bottom') pendingScrollAction.current = { type: 'preserve-prepend', ...snapshot };
      setMessages(current => mergeHistoryPage(current, mapped, 'older'));
      setNextCursor(page.nextCursor);
    } catch {
      if (controller.signal.aborted || !mounted.current || generation !== historyGeneration.current || firebaseAuth.currentUser !== identity) return;
      if (hadLoadMoreFocus) restoreFocus.current = 'messages';
      setHistoryError('No pudimos cargar los mensajes anteriores.');
    } finally {
      olderPending.current = false;
      if (mounted.current && generation === historyGeneration.current && firebaseAuth.currentUser === identity) setLoadingOlder(false);
    }
  }, [currentUserId, nextCursor, roomId]);

  const startCatchup = useCallback((isCurrent: () => boolean, isJoined: () => boolean, isConnected: () => boolean) => {
    if (!isCurrent() || !isJoined() || !isConnected()) return;
    if (!catchupBaseline.current) catchupBaseline.current = new Set(seenMessageIds.current);
    const baseline = catchupBaseline.current;
    catchupAbort.current?.abort();
    const controller = new AbortController();
    catchupAbort.current = controller;
    const generation = ++catchupGeneration.current;
    setCatchupStatus('loading');
    void (async () => {
      try {
        let cursor: string | null = null;
        const visited = new Set<string>();
        const pages: Message[][] = [];
        while (true) {
          const raw = await api.listMessages(roomId, cursor ? { cursor, signal: controller.signal } : { signal: controller.signal });
          if (controller.signal.aborted || !isCurrent() || generation !== catchupGeneration.current || !isJoined()) return;
          const page = normalizeHistoryResult(raw);
          pages.push(page.messages);
          if (page.messages.some(message => baseline.has(message.id)) || !page.nextCursor) break;
          if (visited.has(page.nextCursor)) throw new Error('Cursor de historial repetido');
          visited.add(page.nextCursor);
          cursor = page.nextCursor;
        }
        const mapped = pages.reverse().flat().map(message => fromMessage(message, currentUserId));
        const newCount = new Set(mapped.filter(message => !seenMessageIds.current.has(message.id)).map(message => message.id)).size;
        if (newCount > 0 && (!visibleRef.current || document.visibilityState === 'hidden' || userScrolledUp.current)) {
          setUnreadCount(count => count + newCount);
        } else if (newCount > 0 && (!olderPending.current || !messagesListRef.current || isNearBottom(messagesListRef.current))) {
          pendingScrollAction.current = { type: 'to-bottom' };
          setUnreadCount(0);
        }
        for (const message of mapped) seenMessageIds.current.add(message.id);
        setMessages(current => mergeHistoryPage(current, mapped, 'catchup'));
        catchupBaseline.current = null;
        setCatchupStatus('ready');
      } catch {
        if (controller.signal.aborted || !isCurrent() || generation !== catchupGeneration.current || !isJoined()) return;
        setCatchupStatus('error');
      } finally {
        if (generation === catchupGeneration.current) catchupAbort.current = null;
      }
    })();
  }, [currentUserId, roomId]);

  const cancelCatchup = useCallback((resetStatus = true) => {
    catchupGeneration.current++;
    catchupAbort.current?.abort();
    catchupAbort.current = null;
    catchupBaseline.current = null;
    if (resetStatus) setCatchupStatus('idle');
  }, []);

  const handleLiveMessage = useCallback((value: LiveRoomMessage) => {
    if (!value.messageId || (value.roomId && value.roomId !== roomId) || seenMessageIds.current.has(value.messageId)) return null;
    seenMessageIds.current.add(value.messageId);
    playCallSound(value.authorId === currentUserId ? 'message-sent' : 'message-received');
    const container = messagesListRef.current;
    const actuallyNearBottom = !container || isNearBottom(container);
    const atBottom = !userScrolledUp.current;
    const forceBottomForOwnSend = ownSendPendingCount.current > 0 && value.authorId === currentUserId;
    if (forceBottomForOwnSend) ownSendPendingCount.current = Math.max(0, ownSendPendingCount.current - 1);
    const shouldScroll = forceBottomForOwnSend || (visibleRef.current && document.visibilityState !== 'hidden' && atBottom && (!olderPending.current || actuallyNearBottom));
    if (shouldScroll) {
      pendingScrollAction.current = { type: 'to-bottom' };
      userScrolledUp.current = false;
      setUnreadCount(0);
    } else {
      setUnreadCount(count => count + 1);
    }
    const message = fromMessage({ ...value, id: value.messageId, roomId }, currentUserId);
    setMessages(current => appendLiveMessage(current, message));
    if (value.authorId !== currentUserId) setAnnouncement(`Nuevo mensaje de ${message.sender}, ${message.time}: ${message.text}`);
  }, [currentUserId, roomId]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      historyGeneration.current++;
      historyAbort.current?.abort();
      catchupGeneration.current++;
      catchupAbort.current?.abort();
    };
  }, []);

  useLayoutEffect(() => {
    const action = pendingScrollAction.current;
    const container = messagesListRef.current;
    const footerChanged = previousFooterState.current !== null && (
      previousFooterState.current.chatError !== chatError
      || previousFooterState.current.notice !== footer.notice
      || previousFooterState.current.realtime !== footer.realtime
    );
    previousFooterState.current = { chatError, ...footer };
    if (action && container) {
      pendingScrollAction.current = null;
      if (action.type === 'preserve-prepend') container.scrollTop = Math.max(0, action.scrollTop + (container.scrollHeight - action.scrollHeight));
      else container.scrollTop = container.scrollHeight;
    } else if (footerChanged && !userScrolledUp.current && !olderPending.current && container) {
      container.scrollTop = container.scrollHeight;
    }
    if (restoreFocus.current) {
      const target = restoreFocus.current;
      restoreFocus.current = null;
      if (target === 'older' && loadMoreRef.current && !loadMoreRef.current.disabled) loadMoreRef.current.focus({ preventScroll: true });
      else (retryRef.current ?? container)?.focus({ preventScroll: true });
    }
  }, [messages, nextCursor, loadingOlder, historyError, chatError, footer.notice, footer.realtime]);

  useLayoutEffect(() => {
    if (!visible) return;
    const revealLatest = () => {
      if (document.visibilityState === 'hidden' || userScrolledUp.current) return;
      const container = messagesListRef.current;
      if (container) container.scrollTop = container.scrollHeight;
      setUnreadCount(0);
    };
    revealLatest();
    document.addEventListener('visibilitychange', revealLatest);
    return () => document.removeEventListener('visibilitychange', revealLatest);
  }, [visible]);

  const handleMessagesScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    if (!visibleRef.current) return;
    const atBottom = isNearBottom(event.currentTarget);
    userScrolledUp.current = !atBottom;
    if (atBottom) setUnreadCount(0);
  }, []);

  const jumpToLatest = useCallback(() => {
    const container = messagesListRef.current;
    if (container) container.scrollTop = container.scrollHeight;
    pendingScrollAction.current = null;
    userScrolledUp.current = false;
    setUnreadCount(0);
    container?.focus();
  }, []);

  const sendMessage = useCallback((event: FormEvent<HTMLFormElement>, canSend: boolean) => {
    event.preventDefault();
    const text = draft.trim();
    const socket = getSocket();
    const identity = firebaseAuth.currentUser;
    if (!canSend || !socket?.connected || !text || text.length > 2000) return;
    const connectionId = socket.id;
    const sendId = ++sendSequence.current;
    failedSendId.current = null;
    chatErrorCooldown.current = false;
    setChatError('');
    setDraft('');
    inFlightSends.current.set(sendId, text);
    ownSendPendingCount.current++;
    sendingCountRef.current++;
    setSendingCount(sendingCountRef.current);
    socket.volatile.timeout(12_000).emit('chat:send', { text }, (error: Error | null, ack?: { ok: boolean }) => {
      if (getSocket() !== socket || firebaseAuth.currentUser !== identity || !socket.connected || socket.id !== connectionId) return;
      inFlightSends.current.delete(sendId);
      sendingCountRef.current = Math.max(0, sendingCountRef.current - 1);
      setSendingCount(sendingCountRef.current);
      if (error) {
        ownSendPendingCount.current = Math.max(0, ownSendPendingCount.current - 1);
        failedSendId.current = sendId;
        chatErrorCooldown.current = true;
        setChatError('No pudimos confirmar el envío. Revisa el historial antes de volver a enviarlo.');
      } else if (!ack?.ok) {
        ownSendPendingCount.current = Math.max(0, ownSendPendingCount.current - 1);
        failedSendId.current = sendId;
        setChatError('No pudimos enviar el mensaje.');
        setDraft(current => current || text);
      } else if (failedSendId.current === null) {
        setChatError('');
      }
    });
  }, [draft, getSocket]);
  const resetPendingSends = useCallback(() => {
    sendingCountRef.current = 0;
    setSendingCount(0);
    ownSendPendingCount.current = 0;
    if (inFlightSends.current.size > 0) {
      const unsent = Array.from(inFlightSends.current.values()).join('\n');
      inFlightSends.current.clear();
      setDraft(current => current || unsent);
      setChatError('No pudimos enviar el mensaje por pérdida de conexión.');
    }
  }, []);
  const shouldSuppressSocketError = useCallback((code: string | undefined, joined: boolean) => {
    if (code === 'AUTHORIZATION_BUSY' && joined && sendingCountRef.current === 0) return true;
    const isChatScopedError = code === 'MESSAGE_INVALID' || code === 'AUTHORIZATION_BUSY'
      || code === 'EVENT_FAILED' || code === 'AUTHORIZATION_UNAVAILABLE';
    if (joined && isChatScopedError && (sendingCountRef.current > 0 || chatErrorCooldown.current)) {
      chatErrorCooldown.current = false;
      return true;
    }
    return false;
  }, []);

  return {
    state: { messages, historyStatus, historyError, catchupStatus, nextCursor, loadingOlder, unreadCount, announcement },
    elements: { messagesListRef, loadMoreRef, retryRef },
    history: { loadInitialHistory, loadOlderMessages, startCatchup, cancelCatchup },
    incoming: handleLiveMessage,
    scroll: { handleMessagesScroll, jumpToLatest },
    outgoing: {
      draft,
      setDraft,
      chatError,
      sendingCount,
      sendMessage,
      resetPendingSends,
      shouldSuppressSocketError,
    },
  };
}
