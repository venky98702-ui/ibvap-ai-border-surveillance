import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

/**
 * Console-wide fault registry. Components report a fault while it is true and
 * clear it when it recovers or unmounts, so the header never claims the
 * system is fully operational while something is down.
 */
export interface SystemFault {
  id: string;
  label: string;
}

interface SystemStatusValue {
  faults: SystemFault[];
  setFault: (id: string, label: string | null) => void;
}

const NOOP_STATUS: SystemStatusValue = { faults: [], setFault: () => {} };

const SystemStatusContext = createContext<SystemStatusValue>(NOOP_STATUS);

export function SystemStatusProvider({ children }: { children: ReactNode }) {
  const [faultMap, setFaultMap] = useState<Record<string, string>>({});

  const setFault = useCallback((id: string, label: string | null) => {
    setFaultMap(current => {
      if (label === null) {
        if (!(id in current)) return current;
        const next = { ...current };
        delete next[id];
        return next;
      }
      if (current[id] === label) return current;
      return { ...current, [id]: label };
    });
  }, []);

  const value = useMemo<SystemStatusValue>(
    () => ({ faults: Object.entries(faultMap).map(([id, label]) => ({ id, label })), setFault }),
    [faultMap, setFault]
  );

  return <SystemStatusContext.Provider value={value}>{children}</SystemStatusContext.Provider>;
}

export function useSystemStatus() {
  return useContext(SystemStatusContext);
}

/** Report `label` as an active fault under `id`; pass null when healthy. Cleared on unmount. */
export function useReportFault(id: string, label: string | null) {
  const { setFault } = useSystemStatus();
  useEffect(() => {
    setFault(id, label);
  }, [id, label, setFault]);
  useEffect(() => () => setFault(id, null), [id, setFault]);
}
