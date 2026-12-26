import { useEffect, useState } from "react";
import { CheckCircle2, AlertTriangle, Loader2 } from "lucide-react";

type HealthState =
  | { kind: "loading" }
  | { kind: "ok"; timestamp: string }
  | { kind: "error"; message: string };

export default function App() {
  const [health, setHealth] = useState<HealthState>({ kind: "loading" });

  useEffect(() => {
    let active = true;

    fetch("/api/health")
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        return (await res.json()) as { status: string; timestamp: string };
      })
      .then((data) => {
        if (!active) return;
        if (data.status === "ok") {
          setHealth({ kind: "ok", timestamp: data.timestamp });
        } else {
          setHealth({ kind: "error", message: `Service status: ${data.status}` });
        }
      })
      .catch((err: unknown) => {
        if (!active) return;
        setHealth({
          kind: "error",
          message: err instanceof Error ? err.message : "Unable to reach API",
        });
      });

    return () => {
      active = false;
    };
  }, []);

  return (
    <main className="min-h-screen bg-stone-50 text-slate-900 flex items-center justify-center p-6">
      <div className="w-full max-w-lg rounded-2xl border border-stone-200 bg-white p-8 shadow-sm">
        <p className="text-xs font-semibold uppercase tracking-wider text-emerald-800">
          Holt Village Boules
        </p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
          Holt Village Boules Tournament
        </h1>
        <p className="mt-2 text-sm text-slate-600">
          64-team knockout tournament scaffold is running on Cloudflare Workers
          with D1, Durable Objects, and KV.
        </p>

        <div className="mt-6 rounded-xl border border-stone-200 bg-stone-50 p-4">
          <div className="flex items-center gap-2 text-sm font-medium">
            {health.kind === "loading" && (
              <>
                <Loader2 className="h-4 w-4 animate-spin text-slate-600" />
                <span className="text-slate-700">Checking /api/health...</span>
              </>
            )}
            {health.kind === "ok" && (
              <>
                <CheckCircle2 className="h-4 w-4 text-emerald-700" />
                <span className="text-emerald-800">
                  API Healthy (D1, Durable Object, KV)
                </span>
              </>
            )}
            {health.kind === "error" && (
              <>
                <AlertTriangle className="h-4 w-4 text-amber-700" />
                <span className="text-amber-800">
                  Health check error: {health.message}
                </span>
              </>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}
