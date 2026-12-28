import { useEffect, useRef, useState } from "react";

const SAVED = "studio-alerts";
let audio: AudioContext | null = null;

function chime(): void {
  audio ??= new AudioContext();
  void audio.resume(); // Browsers allow sound only after a click on the page.
  [660, 880].forEach((pitch, i) => {
    const tone = audio!.createOscillator(), volume = audio!.createGain(), start = audio!.currentTime + i * 0.18;
    tone.frequency.value = pitch;
    volume.gain.setValueAtTime(0.15, start);
    volume.gain.exponentialRampToValueAtTime(0.001, start + 0.35);
    tone.connect(volume).connect(audio!.destination);
    tone.start(start);
    tone.stop(start + 0.4);
  });
}

function notify(text: string): void {
  try {
    if ("Notification" in window && Notification.permission === "granted") new Notification("Visionaries AI Studio", { body: text, tag: "studio-request" });
  } catch { /* Some phones allow notifications only from an installed app. The sound still plays. */ }
}

/** Alerts this browser about new requests while the dashboard is open, also in a background tab. */
export function useAlerts(requests: number | undefined): { on: boolean; toggle: () => Promise<void> } {
  const [on, setOn] = useState(() => localStorage.getItem(SAVED) === "on");
  const before = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (requests === undefined) return;
    if (on && before.current !== undefined && requests > before.current) {
      chime();
      notify("A customer is waiting for your team.");
    }
    before.current = requests;
  }, [requests, on]);
  return {
    on,
    toggle: async () => {
      if (!on) {
        chime();
        if ("Notification" in window && Notification.permission === "default") await Notification.requestPermission();
      }
      localStorage.setItem(SAVED, on ? "off" : "on");
      setOn(!on);
    },
  };
}

/** Read before the first request for data, because alerts need the page to refresh in the background. */
export const alertsSaved = () => localStorage.getItem(SAVED) === "on";
