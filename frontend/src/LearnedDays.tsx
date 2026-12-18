import { useEffect, useState } from "react";
import { api } from "./api";

export function useLearnedDays() {
  const [days, setDays] = useState<number | null>(null);
  useEffect(() => {
    let stopped = false;
    let start: { wall: number; monotonic: number } | null = null;
    let sequence = 0;
    let latestResponse = 0;

    const pulse = (continueVisible: boolean) => {
      const end = Date.now();
      const monotonic = performance.now();
      const previous = start;
      start = continueVisible ? { wall: end, monotonic } : null;
      if (
        !previous ||
        end <= previous.wall ||
        end - previous.wall > 15_000 ||
        Math.abs(end - previous.wall - (monotonic - previous.monotonic)) > 1_000
      )
        return;
      const request = ++sequence;
      void fetch("/api/study-days", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ start: previous.wall, end }),
        keepalive: true,
      })
        .then(async (response) => {
          if (!response.ok) return;
          const result = await response.json();
          if (!stopped && request > latestResponse) {
            latestResponse = request;
            setDays(result.days);
          }
        })
        .catch(() => {
          // The next visible interval can still be saved when the service returns.
        });
    };

    const visible = () => document.visibilityState === "visible";
    const visibilityChanged = () => pulse(visible());
    const pageHidden = () => pulse(false);
    const pageShown = () => {
      if (visible() && !start) {
        start = { wall: Date.now(), monotonic: performance.now() };
      }
    };
    let timer: number | undefined;
    void api("/study-days")
      .then((result) => {
        if (stopped) return;
        setDays(result.days);
        pageShown();
        timer = window.setInterval(visibilityChanged, 5_000);
        document.addEventListener("visibilitychange", visibilityChanged);
        window.addEventListener("pagehide", pageHidden);
        window.addEventListener("pageshow", pageShown);
      })
      .catch(() => {});
    return () => {
      stopped = true;
      pageHidden();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visibilityChanged);
      window.removeEventListener("pagehide", pageHidden);
      window.removeEventListener("pageshow", pageShown);
    };
  }, []);
  return days;
}
