// Web Push subscription (iOS: requires the PWA to be added to the Home Screen, iOS 16.4+).
const b64ToBytes = (b64: string) => {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

export const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

export async function subscribePush(): Promise<PushSubscriptionJSON> {
  const key = import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined;
  if (!key) throw new Error("VITE_VAPID_PUBLIC_KEY לא הוגדר");
  if (!pushSupported()) throw new Error("הדפדפן אינו תומך ב־Push. באייפון: הוסף למסך הבית ופתח משם.");
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error("ההרשאה להתראות נדחתה");
  const reg = await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) }));
  return sub.toJSON();
}
