import { Platform, AppState } from 'react-native';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';
import axios from 'axios';

const LAST_AGENT_NOTIF_KEY = '@agent_last_seen_notif_id';
const PROJECT_ID = '3e6ad47b-abfb-4d56-8a89-e7138241f693';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
  }),
});

const listeners = new Set();
const firedIds = new Set();

export function subscribeAgentNotifications(cb) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function emitUpdate(notifications) {
  for (const cb of listeners) {
    try {
      cb(notifications);
    } catch (e) {}
  }
}

export async function setupAgentNotificationChannelAndPermissions() {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('civic_alerts', {
      name: 'Field Dispatch Alerts',
      importance: Notifications.AndroidImportance.MAX,
      vibrationPattern: [0, 300, 200, 300],
      lightColor: '#F59E0B',
      sound: 'default',
      enableVibrate: true,
      showBadge: true,
    });
    await Notifications.setNotificationChannelAsync('default', {
      name: 'default',
      importance: Notifications.AndroidImportance.MAX,
      vibrationPattern: [0, 250, 250, 250],
      lightColor: '#10B981',
      sound: 'default',
    });
  }

  const { status: existingStatus } = await Notifications.getPermissionsAsync();
  let finalStatus = existingStatus;
  if (existingStatus !== 'granted') {
    const { status } = await Notifications.requestPermissionsAsync();
    finalStatus = status;
  }
  return finalStatus === 'granted';
}

export async function registerAgentPushToken(API_URL, userToken) {
  try {
    const granted = await setupAgentNotificationChannelAndPermissions();
    if (!granted || !Device.isDevice) return null;

    const tokenRes = await Notifications.getExpoPushTokenAsync({ projectId: PROJECT_ID });
    const pushToken = tokenRes?.data;
    if (pushToken) {
      await axios.put(
        `${API_URL}/agent/push-token`,
        { pushToken },
        { headers: { Authorization: `Bearer ${userToken}` }, timeout: 8000 }
      );
    }
    return pushToken;
  } catch (err) {
    console.log('Agent Expo Push Token skipped:', err.message);
    return null;
  }
}

async function triggerLocalAgentPush(notif) {
  if (!notif || firedIds.has(notif.id)) return;
  firedIds.add(notif.id);

  try {
    await Notifications.scheduleNotificationAsync({
      content: {
        title: notif.title || 'Field Dispatch Alert',
        body: notif.message || '',
        sound: 'default',
        data: {
          notificationId: notif.id,
          reportId: notif.report_id || null,
          type: notif.type || 'task',
        },
        ...(Platform.OS === 'android' ? { channelId: 'civic_alerts' } : {}),
      },
      trigger: null,
    });
  } catch (e) {
    console.log('Agent local push failed:', e.message);
  }
}

export function startAgentNotificationEngine(API_URL, userToken, navigationRef) {
  if (!API_URL || !userToken) return () => {};

  let stopped = false;
  let pollTimer = null;
  let xhr = null;
  let sseReconnectTimer = null;

  registerAgentPushToken(API_URL, userToken);

  const syncAgentNotifications = async (isInitialSeed = false) => {
    if (stopped) return;
    try {
      const savedIdStr = await AsyncStorage.getItem(LAST_AGENT_NOTIF_KEY);
      const lastSeenId = savedIdStr ? parseInt(savedIdStr, 10) : 0;

      const res = await axios.get(`${API_URL}/agent/notifications`, {
        headers: { Authorization: `Bearer ${userToken}` },
        timeout: 8000,
      });
      const list = res.data?.notifications || [];
      emitUpdate(list);

      if (list.length === 0) return;
      const maxId = Math.max(...list.map((n) => Number(n.id) || 0));

      if (isInitialSeed && !savedIdStr) {
        await AsyncStorage.setItem(LAST_AGENT_NOTIF_KEY, String(maxId));
        list.forEach((n) => firedIds.add(n.id));
        return;
      }

      const fresh = list
        .filter((n) => Number(n.id) > lastSeenId && !n.is_read)
        .sort((a, b) => a.id - b.id);

      for (const n of fresh) {
        await triggerLocalAgentPush(n);
      }

      if (maxId > lastSeenId) {
        await AsyncStorage.setItem(LAST_AGENT_NOTIF_KEY, String(maxId));
      }
    } catch (e) {}
  };

  const connectSSE = () => {
    if (stopped) return;
    try {
      let processedLen = 0;
      xhr = new XMLHttpRequest();
      xhr.open('GET', `${API_URL}/agent/notifications/stream?token=${encodeURIComponent(userToken)}`, true);

      xhr.onprogress = async () => {
        if (stopped) return;
        const text = xhr.responseText || '';
        const chunk = text.slice(processedLen);
        processedLen = text.length;
        const lines = chunk.split('\n');
        for (const line of lines) {
          if (line.startsWith('data: ')) {
            try {
              const payload = JSON.parse(line.slice(6).trim());
              if (payload.event === 'notification' && payload.notification) {
                const n = payload.notification;
                await triggerLocalAgentPush(n);
                await AsyncStorage.setItem(LAST_AGENT_NOTIF_KEY, String(n.id));
                syncAgentNotifications(false);
              }
            } catch (parseErr) {}
          }
        }
      };

      xhr.onerror = xhr.onloadend = () => {
        if (!stopped) {
          sseReconnectTimer = setTimeout(connectSSE, 8000);
        }
      };

      xhr.send();
    } catch (e) {}
  };

  syncAgentNotifications(true);
  connectSSE();

  pollTimer = setInterval(() => {
    syncAgentNotifications(false);
  }, 5000);

  const appStateSub = AppState.addEventListener('change', (state) => {
    if (state === 'active' && !stopped) {
      syncAgentNotifications(false);
    }
  });

  const recvSub = Notifications.addNotificationReceivedListener((notification) => {
    const id = notification?.request?.content?.data?.notificationId;
    if (id) firedIds.add(Number(id));
    syncAgentNotifications(false);
  });

  const respSub = Notifications.addNotificationResponseReceivedListener(async (response) => {
    const data = response?.notification?.request?.content?.data || {};
    const nav = navigationRef?.current;
    if (!nav || !nav.isReady()) return;

    if (data.reportId) {
      try {
        const res = await axios.get(`${API_URL}/agent/reports`, {
          headers: { Authorization: `Bearer ${userToken}` },
          timeout: 6000,
        });
        const match = (res.data || []).find((r) => Number(r.id) === Number(data.reportId));
        if (match) {
          nav.navigate('Resolution', { report: match });
          return;
        }
      } catch (e) {}
    }
    nav.navigate('Dashboard');
  });

  return () => {
    stopped = true;
    if (pollTimer) clearInterval(pollTimer);
    if (sseReconnectTimer) clearTimeout(sseReconnectTimer);
    try { xhr?.abort(); } catch (e) {}
    appStateSub?.remove();
    recvSub?.remove();
    respSub?.remove();
  };
}
