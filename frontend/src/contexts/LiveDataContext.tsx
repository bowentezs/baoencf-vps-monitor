/**
 * LiveDataContext - 实时数据上下文
 * 优先通过 WebSocket 接收实时数据，HTTP 轮询作为断线兜底
 */
import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import {
  DEFAULT_LIVE_POLL_CONFIG,
  getLivePollDelay,
  getFallbackViewerExpiry,
  isViewerWindowExpired,
  LIVE_POLL_SETTINGS_UPDATED_EVENT,
  normalizeLivePollConfig,
  shouldReconnectLiveWebSocket,
  type LivePollConfig,
} from './livePolling';
import { clearCachedPublicSettings, fetchPublicSettings, normalizePublicSettings, setCachedPublicSettings } from '../utils/publicSettings';
import { clearCachedPublicBootstrap, fetchPublicBootstrap, getCachedPublicBootstrap } from '../utils/publicBootstrap';
import { normalizeLiveDataResponse, normalizeViewerTokenResponse } from '../utils/liveDataResponse';
import {
  isEmptyLiveSnapshot,
  LIVE_EMPTY_SNAPSHOT_GRACE_MS,
  shouldDeferLiveSnapshot,
} from '../utils/liveSnapshotGuard';
import { notifyPublicDataUpdated, subscribePublicDataUpdated } from '../utils/publicDataEvents';
import { notifyWebsiteMonitorsUpdated, type WebsiteMonitorsUpdateDetail } from '../utils/websiteMonitorEvents';
import { useAuth } from './AuthContext';


export interface DockerContainerInfo {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  created: number;
}

export interface UnlockItem {
  platform: string;
  status: string;
  region?: string;
  detail?: string;
}

export interface LiveRecord {
  cpu: number;
  gpu?: number;
  ram: number;
  ram_total: number;
  swap: number;
  swap_total: number;
  disk: number;
  disk_total: number;
  net_in: number;
  net_out: number;
  net_total_up: number;
  net_total_down: number;
  load: number;
  temp: number;
  uptime: number;
  process_count: number;
  connections: number;
  connections_udp: number;
  message?: string;
  docker_containers?: DockerContainerInfo[];
  unlock_items?: UnlockItem[];
}

export interface LiveDataResponse {
  online: string[];
  clients: Array<{ uuid: string; name: string; lastReportTime: number; region?: string } & Partial<LiveRecord>>;
  data: Record<string, LiveRecord>;
  count: number;
  timestamp: number;
  metadata_version?: string;
}

type LiveDataSnapshotMessage = LiveDataResponse & { type: 'snapshot' };

interface LiveDataUpdateMessage {
  type: 'update';
  client: string;
  name?: string;
  data?: Partial<LiveRecord>;
  timestamp: number;
}

interface LiveDataRemoveMessage {
  type: 'remove';
  client: string;
  timestamp: number;
}

interface LiveDataViewerExpiredMessage {
  type: 'viewer_expired';
  timestamp: number;
}

interface LiveDataMetadataChangedMessage {
  type: 'metadata_changed';
  timestamp: number;
  websites?: true | WebsiteMonitorsUpdateDetail;
  clients?: {
    upsert?: unknown[];
    remove?: string[];
  };
}

const LIVE_WS_INITIAL_SNAPSHOT_TIMEOUT_MS = 4_000;
const LIVE_VIEWER_WS_PROTOCOL = 'cf-monitor-viewer';
const LIVE_UPDATE_BATCH_WINDOW_MS = 250;

export function buildLiveWebSocketUrl(origin: string, pathname = '/api/ws/live'): string {
  const url = new URL(pathname, origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
}

export function buildLiveWebSocketProtocols(viewerToken: string): string[] {
  return [LIVE_VIEWER_WS_PROTOCOL, viewerToken];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Failed to load live data';
}

function isSnapshotMessage(value: unknown): value is LiveDataSnapshotMessage {
  return isRecord(value) && value.type === 'snapshot' && normalizeLiveDataResponse(value) !== null;
}

function isUpdateMessage(value: unknown): value is LiveDataUpdateMessage {
  return isRecord(value) && value.type === 'update' && typeof value.client === 'string' && typeof value.timestamp === 'number';
}

function isRemoveMessage(value: unknown): value is LiveDataRemoveMessage {
  return isRecord(value) && value.type === 'remove' && typeof value.client === 'string';
}

function isViewerExpiredMessage(value: unknown): value is LiveDataViewerExpiredMessage {
  return isRecord(value) && value.type === 'viewer_expired' && typeof value.timestamp === 'number';
}

function isMetadataChangedMessage(value: unknown): value is LiveDataMetadataChangedMessage {
  return isRecord(value) && value.type === 'metadata_changed';
}

export function applyLiveUpdatesBatch(
  current: LiveDataResponse | null,
  messages: LiveDataUpdateMessage[],
): LiveDataResponse {
  const base: LiveDataResponse = current || {
    online: [],
    clients: [],
    data: {},
    count: 0,
    timestamp: 0,
  };
  if (messages.length === 0) return base;

  let nextOnline = base.online;
  const onlineSet = new Set(base.online);
  let onlineChanged = false;
  const nextData = { ...base.data };
  const clientIndexByUuid = new Map<string, number>();
  for (let i = 0; i < base.clients.length; i += 1) {
    clientIndexByUuid.set(base.clients[i].uuid, i);
  }
  let nextClients = base.clients;
  let clientsCloned = false;
  let maxTimestamp = base.timestamp;

  for (const message of messages) {
    const uuid = message.client;
    if (message.timestamp > maxTimestamp) maxTimestamp = message.timestamp;
    const prevRecord = nextData[uuid];
    const nextRecord = {
      ...(prevRecord || {}),
      ...(message.data || {}),
      lastReportTime: message.timestamp,
    } as LiveRecord;
    nextData[uuid] = nextRecord;

    if (!onlineSet.has(uuid)) {
      if (!onlineChanged) {
        nextOnline = [...base.online];
        onlineChanged = true;
      }
      onlineSet.add(uuid);
      nextOnline.push(uuid);
    }

    const existingIdx = clientIndexByUuid.get(uuid);
    const previousName = existingIdx !== undefined
      ? (clientsCloned ? nextClients[existingIdx]?.name : base.clients[existingIdx]?.name)
      : undefined;
    const nextClient = {
      ...nextRecord,
      uuid,
      name: message.name || previousName || uuid,
      lastReportTime: message.timestamp,
    };
    if (!clientsCloned) {
      nextClients = [...base.clients];
      clientsCloned = true;
    }
    if (existingIdx !== undefined) {
      nextClients[existingIdx] = nextClient;
    } else {
      clientIndexByUuid.set(uuid, nextClients.length);
      nextClients.push(nextClient);
    }
  }

  return {
    online: nextOnline,
    clients: nextClients,
    data: nextData,
    count: nextOnline.length,
    timestamp: maxTimestamp,
  };
}

export function applyLiveUpdate(
  current: LiveDataResponse | null,
  message: LiveDataUpdateMessage,
): LiveDataResponse {
  return applyLiveUpdatesBatch(current, [message]);
}

export function applyLiveRemove(
  current: LiveDataResponse | null,
  message: LiveDataRemoveMessage,
): LiveDataResponse | null {
  if (!current) return current;
  const { [message.client]: _removed, ...data } = current.data;
  const online = current.online.filter(uuid => uuid !== message.client);

  return {
    ...current,
    online,
    clients: current.clients.filter(client => client.uuid !== message.client),
    data,
    count: online.length,
    timestamp: message.timestamp,
  };
}

interface LiveDataContextType {
  liveData: LiveDataResponse | null;
  loading: boolean;
  error: string | null;
  viewerExpired: boolean;
  viewerExpiresAt: number | null;
  refresh: () => void;
}

const LiveDataContext = createContext<LiveDataContextType>({
  liveData: null,
  loading: true,
  error: null,
  viewerExpired: false,
  viewerExpiresAt: null,
  refresh: () => {},
});

export function useLiveData() {
  return useContext(LiveDataContext);
}

interface LiveDataProviderProps {
  children: React.ReactNode;
  enabled?: boolean;
  viewer?: boolean;
}

export function LiveDataProvider({ children, enabled = true, viewer = true }: LiveDataProviderProps) {
  const { authLoading, isAuthenticated } = useAuth();
  const includeHidden = !authLoading && isAuthenticated;
  const [liveData, setLiveData] = useState<LiveDataResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [viewerExpired, setViewerExpired] = useState(false);
  const [viewerExpiresAt, setViewerExpiresAt] = useState<number | null>(null);
  const liveDataRef = useRef<LiveDataResponse | null>(null);
  const pendingEmptySnapshotRef = useRef<LiveDataResponse | null>(null);
  const emptySnapshotTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingUpdatesRef = useRef(new Map<string, LiveDataUpdateMessage>());
  const pendingUpdatesTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRemovalTimeoutsRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const initialSnapshotTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const wsOpenRef = useRef(false);
  const wsExpiredRef = useRef(false);
  const metadataVersionRef = useRef<string | null>(null);
  const pollConfigRef = useRef<LivePollConfig>(DEFAULT_LIVE_POLL_CONFIG);
  const fallbackExpiresAtRef = useRef<number | null>(null);
  const activeSinceRef = useRef<number | null>(
    enabled && viewer ? Date.now() : null,
  );

  const clearPendingEmptySnapshot = useCallback(() => {
    pendingEmptySnapshotRef.current = null;
    if (emptySnapshotTimeoutRef.current) {
      clearTimeout(emptySnapshotTimeoutRef.current);
      emptySnapshotTimeoutRef.current = null;
    }
  }, []);

  const commitLiveData = useCallback((next: LiveDataResponse | null) => {
    liveDataRef.current = next;
    setLiveData(next);
  }, []);

  const cancelPendingRemoval = useCallback((clientId: string) => {
    const timeout = pendingRemovalTimeoutsRef.current.get(clientId);
    if (!timeout) return;
    clearTimeout(timeout);
    pendingRemovalTimeoutsRef.current.delete(clientId);
  }, []);

  const clearPendingUpdates = useCallback(() => {
    pendingUpdatesRef.current.clear();
    if (pendingUpdatesTimerRef.current) {
      clearTimeout(pendingUpdatesTimerRef.current);
      pendingUpdatesTimerRef.current = null;
    }
  }, []);

  const flushPendingUpdates = useCallback(() => {
    if (pendingUpdatesTimerRef.current) {
      clearTimeout(pendingUpdatesTimerRef.current);
      pendingUpdatesTimerRef.current = null;
    }
    if (pendingUpdatesRef.current.size === 0) return;
    const batch = Array.from(pendingUpdatesRef.current.values());
    pendingUpdatesRef.current.clear();
    commitLiveData(applyLiveUpdatesBatch(liveDataRef.current, batch));
  }, [commitLiveData]);

  const enqueueLiveUpdate = useCallback((message: LiveDataUpdateMessage) => {
    if (!liveDataRef.current) {
      commitLiveData(applyLiveUpdatesBatch(null, [message]));
      return;
    }
    pendingUpdatesRef.current.set(message.client, message);
    if (!pendingUpdatesTimerRef.current) {
      pendingUpdatesTimerRef.current = setTimeout(() => {
        pendingUpdatesTimerRef.current = null;
        flushPendingUpdates();
      }, LIVE_UPDATE_BATCH_WINDOW_MS);
    }
  }, [commitLiveData, flushPendingUpdates]);

  const clearPendingRemovals = useCallback(() => {
    for (const timeout of pendingRemovalTimeoutsRef.current.values()) clearTimeout(timeout);
    pendingRemovalTimeoutsRef.current.clear();
  }, []);

  const applyLiveSnapshot = useCallback((next: LiveDataResponse) => {
    if (!shouldDeferLiveSnapshot(liveDataRef.current, next)) {
      clearPendingEmptySnapshot();
      clearPendingUpdates();
      clearPendingRemovals();
      commitLiveData(next);
      return true;
    }

    pendingEmptySnapshotRef.current = next;
    if (!emptySnapshotTimeoutRef.current) {
      emptySnapshotTimeoutRef.current = setTimeout(() => {
        emptySnapshotTimeoutRef.current = null;
        const pending = pendingEmptySnapshotRef.current;
        pendingEmptySnapshotRef.current = null;
        if (pending) commitLiveData(pending);
      }, LIVE_EMPTY_SNAPSHOT_GRACE_MS);
    }
    return false;
  }, [clearPendingEmptySnapshot, clearPendingRemovals, commitLiveData]);

  const scheduleLiveRemove = useCallback((message: LiveDataRemoveMessage) => {
    if (pendingRemovalTimeoutsRef.current.has(message.client)) return;
    const timeout = setTimeout(() => {
      pendingRemovalTimeoutsRef.current.delete(message.client);
      commitLiveData(applyLiveRemove(liveDataRef.current, message));
    }, LIVE_EMPTY_SNAPSHOT_GRACE_MS);
    pendingRemovalTimeoutsRef.current.set(message.client, timeout);
  }, [commitLiveData]);

  useEffect(() => clearPendingEmptySnapshot, [clearPendingEmptySnapshot]);
  useEffect(() => clearPendingUpdates, [clearPendingUpdates]);
  useEffect(() => clearPendingRemovals, [clearPendingRemovals]);

  const expireViewerSession = useCallback(() => {
    wsExpiredRef.current = true;
    wsOpenRef.current = false;
    fallbackExpiresAtRef.current = null;
    setViewerExpired(true);
    setViewerExpiresAt(null);
    setError(null);
    setLoading(false);
  }, []);

  const ensureFallbackViewerWindow = useCallback((now = Date.now()) => {
    if (fallbackExpiresAtRef.current === null) {
      fallbackExpiresAtRef.current = getFallbackViewerExpiry({
        currentExpiresAt: fallbackExpiresAtRef.current,
        now,
        config: pollConfigRef.current,
      });
      setViewerExpiresAt(fallbackExpiresAtRef.current);
      setViewerExpired(false);
    }
    return fallbackExpiresAtRef.current;
  }, []);

  function applyLiveMetadataVersion(version: string | undefined) {
    if (!version) return;
    if (metadataVersionRef.current === null) {
      metadataVersionRef.current = version;
      return;
    }
    if (metadataVersionRef.current !== version) {
      metadataVersionRef.current = version;
      notifyPublicDataUpdated({ force: true });
    }
  }

  function rememberInitialLiveMetadataVersion(version: string | undefined) {
    if (version && metadataVersionRef.current === null) {
      metadataVersionRef.current = version;
    }
  }

  const fetchLiveData = useCallback(async () => {
    if (authLoading) {
      setLoading(true);
      return;
    }
    if (wsExpiredRef.current) {
      setLoading(false);
      return;
    }
    try {
      const currentPath = typeof window !== 'undefined' ? (window.location.pathname || '/') : '/';
      const res = await fetch(`/api/live/clients?path=${encodeURIComponent(currentPath)}${includeHidden ? '&include_hidden=1' : ''}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = normalizeLiveDataResponse(await res.json());
      if (!data) throw new Error('Invalid live data response');
      applyLiveMetadataVersion(data.metadata_version);
      applyLiveSnapshot(data);
      setError(null);
    } catch (error: unknown) {
      setError(getErrorMessage(error));
    } finally {
      setLoading(false);
    }
  }, [applyLiveSnapshot, authLoading, includeHidden]);

  const refresh = useCallback(() => {
    fetchLiveData();
  }, [fetchLiveData]);

  useEffect(() => {
    if (authLoading) {
      setLoading(true);
      return;
    }
    if (!enabled || !viewer) {
      setLoading(false);
      return;
    }

    let cancelled = false;

    const applySettings = (settings: unknown) => {
      const normalized = normalizePublicSettings(settings);
      if (normalized) {
        setCachedPublicSettings(normalized);
      }
      pollConfigRef.current = normalizeLivePollConfig(normalized);
      fallbackExpiresAtRef.current = null;
    };

    const applyBootstrap = (payload: Awaited<ReturnType<typeof fetchPublicBootstrap>> | null | undefined) => {
      if (payload?.settings) {
        applySettings(payload.settings);
      }
      const live = normalizeLiveDataResponse(payload?.live);
      rememberInitialLiveMetadataVersion(payload?.metadata_version || live?.metadata_version);
      if (live) {
        applyLiveSnapshot(live);
        setLoading(false);
      }
    };

    const loadSettings = (fresh = false) => {
      fetchPublicBootstrap({ ...(fresh ? { cache: 'reload' as const, cacheBust: true } : {}), includeHidden })
        .then((payload) => {
          if (!cancelled) {
            applyBootstrap(payload);
          }
        })
        .catch(() => fetchPublicSettings()
          .then((settings) => {
            if (!cancelled) {
              applySettings(settings);
            }
          })
          .catch(() => {
            if (!cancelled) {
              pollConfigRef.current = DEFAULT_LIVE_POLL_CONFIG;
              fallbackExpiresAtRef.current = null;
            }
          }));
    };

    const handleSettingsUpdated = (event: Event) => {
      if (cancelled) return;
      const detail = event instanceof CustomEvent ? event.detail : null;
      if (detail && typeof detail === 'object') {
        applySettings(detail);
      } else {
        loadSettings();
      }
    };

    loadSettings();
    window.addEventListener(LIVE_POLL_SETTINGS_UPDATED_EVENT, handleSettingsUpdated);
    const unsubscribePublicData = subscribePublicDataUpdated((detail) => {
      if (detail?.clients) return;
      clearCachedPublicBootstrap();
      clearCachedPublicSettings();
      loadSettings(true);
    });

    return () => {
      cancelled = true;
      window.removeEventListener(LIVE_POLL_SETTINGS_UPDATED_EVENT, handleSettingsUpdated);
      unsubscribePublicData();
    };
  }, [applyLiveSnapshot, authLoading, enabled, includeHidden, viewer]);

  useEffect(() => {
    if (authLoading) {
      setLoading(true);
      return;
    }
    if (!enabled || !viewer) {
      setLoading(false);
      return;
    }

    let cancelled = false;

    const clearReconnectTimeout = () => {
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
        reconnectTimeoutRef.current = null;
      }
    };

    const clearInitialSnapshotTimeout = () => {
      if (initialSnapshotTimeoutRef.current) {
        clearTimeout(initialSnapshotTimeoutRef.current);
        initialSnapshotTimeoutRef.current = null;
      }
    };

    const connect = async () => {
      if (cancelled || typeof WebSocket === 'undefined') return;

      let viewerToken = '';
      try {
        const bootstrap = includeHidden ? null : getCachedPublicBootstrap();
        const live = normalizeLiveDataResponse(bootstrap?.live);
        rememberInitialLiveMetadataVersion(bootstrap?.metadata_version || live?.metadata_version);
        if (live) {
          applyLiveSnapshot(live);
          setLoading(false);
        }
        const currentPath = typeof window !== 'undefined' ? (window.location.pathname || '/') : '/';
        const tokenResponse = await fetch(`/api/ws/live-token?path=${encodeURIComponent(currentPath)}`);
        if (!tokenResponse.ok) throw new Error(`HTTP ${tokenResponse.status}`);
        const tokenData = normalizeViewerTokenResponse(await tokenResponse.json());
        if (!tokenData) throw new Error('Invalid live token response');
        viewerToken = tokenData.token;
        setViewerExpiresAt(tokenData.expires_at);
        setViewerExpired(false);
      } catch {
        ensureFallbackViewerWindow();
        void fetchLiveData();
        return;
      }
      if (cancelled || !viewerToken) return;

      const ws = new WebSocket(
        buildLiveWebSocketUrl(window.location.origin, `/api/ws/live${includeHidden ? '?include_hidden=1' : ''}`),
        buildLiveWebSocketProtocols(viewerToken),
      );
      wsRef.current = ws;

      ws.addEventListener('open', () => {
        if (wsRef.current !== ws) return;
        wsOpenRef.current = true;
        clearInitialSnapshotTimeout();
        initialSnapshotTimeoutRef.current = setTimeout(() => {
          if (!cancelled && wsRef.current === ws) {
            void fetchLiveData();
          }
        }, LIVE_WS_INITIAL_SNAPSHOT_TIMEOUT_MS);
      });

      ws.addEventListener('message', (event) => {
        try {
          const message = JSON.parse(event.data);
          if (isSnapshotMessage(message)) {
            clearInitialSnapshotTimeout();
            const { type: _type, ...snapshot } = message;
            const normalized = normalizeLiveDataResponse(snapshot);
            if (!normalized) return;
            applyLiveSnapshot(normalized);
            setLoading(false);
            setError(null);
            if (isEmptyLiveSnapshot(normalized)) {
              void fetchLiveData();
            }
            return;
          }
          if (isUpdateMessage(message)) {
            clearInitialSnapshotTimeout();
            clearPendingEmptySnapshot();
            cancelPendingRemoval(message.client);
            enqueueLiveUpdate(message);
            setLoading(false);
            setError(null);
            return;
          }
          if (isRemoveMessage(message)) {
            clearInitialSnapshotTimeout();
            pendingUpdatesRef.current.delete(message.client);
            scheduleLiveRemove(message);
            setLoading(false);
            return;
          }
          if (isViewerExpiredMessage(message)) {
            clearInitialSnapshotTimeout();
            reconnectLiveWebSocket();
            return;
          }
          if (isMetadataChangedMessage(message)) {
            if (message.websites) notifyWebsiteMonitorsUpdated(message.websites);
            notifyPublicDataUpdated(message.clients ? { clients: message.clients } : undefined);
            return;
          }
        } catch {
          // Ignore malformed live messages and let the HTTP fallback repair state.
        }
      });

      ws.addEventListener('error', () => {
        if (wsRef.current === ws) {
          clearInitialSnapshotTimeout();
          flushPendingUpdates();
          setError('Live WebSocket unavailable');
          void fetchLiveData();
        }
      });

      ws.addEventListener('close', () => {
        if (wsRef.current !== ws) return;
        wsRef.current = null;
        wsOpenRef.current = false;
        flushPendingUpdates();
        if (cancelled) return;
        clearInitialSnapshotTimeout();
        if (!wsExpiredRef.current) {
          void fetchLiveData();
        }
        clearReconnectTimeout();
        if (shouldReconnectLiveWebSocket({ expired: wsExpiredRef.current, hidden: document.hidden })) {
          reconnectTimeoutRef.current = setTimeout(
            () => { void connect(); },
            Math.min(30_000, pollConfigRef.current.idleIntervalMs),
          );
        }
      });
    };

    const reconnectLiveWebSocket = () => {
      wsOpenRef.current = false;
      wsExpiredRef.current = false;
      fallbackExpiresAtRef.current = null;
      setViewerExpired(false);
      setViewerExpiresAt(null);
      setLoading(false);
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        try {
          ws.close();
        } catch {}
      }
      clearReconnectTimeout();
      reconnectTimeoutRef.current = setTimeout(() => { void connect(); }, 0);
    };

    void connect();

    return () => {
      cancelled = true;
      clearReconnectTimeout();
      clearInitialSnapshotTimeout();
      wsOpenRef.current = false;
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        ws.close();
      }
    };
  }, [applyLiveSnapshot, authLoading, cancelPendingRemoval, clearPendingEmptySnapshot, enabled, enqueueLiveUpdate, ensureFallbackViewerWindow, expireViewerSession, fetchLiveData, flushPendingUpdates, includeHidden, scheduleLiveRemove, viewer]);

  // 轮询
  useEffect(() => {
    let cancelled = false;
    let polling = false;
    let lastScheduledDelay = 0;
    let lastScheduleWasIdle = false;

    const clearPollTimeout = () => {
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
      }
    };

    if (authLoading) {
      setLoading(true);
      return () => {
        cancelled = true;
        clearPollTimeout();
      };
    }

    if (!enabled) {
      setLoading(false);
      return () => {
        cancelled = true;
        clearPollTimeout();
      };
    }

    if (!viewer) {
      const scheduleSnapshotPoll = () => {
        clearPollTimeout();
        if (cancelled) return;
        timeoutRef.current = setTimeout(
          pollSnapshot,
          DEFAULT_LIVE_POLL_CONFIG.idleIntervalMs,
        );
      };

      const pollSnapshot = async () => {
        if (polling || cancelled) return;
        polling = true;
        try {
          await fetchLiveData();
        } finally {
          polling = false;
          scheduleSnapshotPoll();
        }
      };

      const handleVisibility = () => {
        clearPollTimeout();
        void pollSnapshot();
      };

      document.addEventListener('visibilitychange', handleVisibility);
      void pollSnapshot();

      return () => {
        cancelled = true;
        clearPollTimeout();
        document.removeEventListener('visibilitychange', handleVisibility);
      };
    }

    const scheduleNextPoll = () => {
      clearPollTimeout();
      if (cancelled) return;
      const now = Date.now();
      if (activeSinceRef.current === null) {
        activeSinceRef.current = now;
      }
      const config = pollConfigRef.current;
      if (wsExpiredRef.current) {
        lastScheduledDelay = 0;
        lastScheduleWasIdle = true;
        return;
      }
      if (wsOpenRef.current) {
        lastScheduledDelay = config.idleIntervalMs;
        lastScheduleWasIdle = true;
        timeoutRef.current = setTimeout(poll, lastScheduledDelay);
        return;
      }
      const fallbackExpiresAt = wsOpenRef.current ? null : ensureFallbackViewerWindow(now);
      if (isViewerWindowExpired({ expiresAt: fallbackExpiresAt, now })) {
        expireViewerSession();
        lastScheduledDelay = 0;
        lastScheduleWasIdle = true;
        return;
      }
      lastScheduledDelay = getLivePollDelay({
        hidden: document.hidden,
        activeSince: activeSinceRef.current,
        now,
        config,
      });
      lastScheduleWasIdle = wsExpiredRef.current || wsOpenRef.current ||
        (activeSinceRef.current !== null && now - activeSinceRef.current >= config.activeMaxDurationMs);
      timeoutRef.current = setTimeout(poll, lastScheduledDelay);
    };

    const poll = async () => {
      if (polling || cancelled) return;
      if (wsOpenRef.current) {
        scheduleNextPoll();
        return;
      }
      const fallbackExpiresAt = wsOpenRef.current ? null : ensureFallbackViewerWindow();
      if (isViewerWindowExpired({ expiresAt: fallbackExpiresAt })) {
        expireViewerSession();
        return;
      }
      polling = true;
      try {
        await fetchLiveData();
      } finally {
        polling = false;
        scheduleNextPoll();
      }
    };

    const handleVisibility = () => {
      refreshVisibleData();
      clearPollTimeout();
      scheduleNextPoll();
    };

    const refreshVisibleData = () => {
      if (cancelled || wsExpiredRef.current || wsOpenRef.current) return;
      activeSinceRef.current = Date.now();
      void fetchLiveData();
    };

    const handleUserActivity = () => {
      if (cancelled) return;
      if (wsExpiredRef.current) return;
      activeSinceRef.current = Date.now();
      if (lastScheduleWasIdle) {
        clearPollTimeout();
        poll();
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', refreshVisibleData);
    window.addEventListener('pointerdown', handleUserActivity);
    window.addEventListener('keydown', handleUserActivity);
    window.addEventListener('scroll', handleUserActivity, { passive: true });
    poll();

    return () => {
      cancelled = true;
      clearPollTimeout();
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', refreshVisibleData);
      window.removeEventListener('pointerdown', handleUserActivity);
      window.removeEventListener('keydown', handleUserActivity);
      window.removeEventListener('scroll', handleUserActivity);
    };
  }, [authLoading, enabled, ensureFallbackViewerWindow, expireViewerSession, fetchLiveData, viewer]);

  return (
    <LiveDataContext.Provider value={{ liveData, loading, error, viewerExpired, viewerExpiresAt, refresh }}>
      {children}
    </LiveDataContext.Provider>
  );
}
