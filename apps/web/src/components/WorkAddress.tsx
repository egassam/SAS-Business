import { useEffect, useRef, useState } from "react";
import { ADDRESS_MAX } from "@sas/core";
import { addresses, type JobAddress } from "../lib/addresses";
import { TextArea } from "./TextArea";

/** Where the work is done, on an estimate or invoice: the client's main address fills in on a new one; pick another or type one. */
export function WorkAddress({ businessId, clientId, value, onChange, fill }: { businessId: string; clientId: string; value: string; onChange: (v: string) => void; /** A new one: fill in the main address. */ fill: boolean }) {
  const [list, setList] = useState<JobAddress[]>([]);
  const filled = useRef("");
  const now = useRef(value);
  now.current = value;
  useEffect(() => {
    setList([]);
    if (!clientId) return;
    let live = true;
    addresses
      .list(businessId, clientId)
      .then((l) => {
        if (!live) return;
        setList(l);
        // Only over an empty box, or the address filled in for the client chosen before.
        if (fill && (now.current === "" || now.current === filled.current)) {
          filled.current = l.find((a) => a.main)?.address ?? "";
          onChange(filled.current);
        }
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [businessId, clientId]);
  const picked = list.find((a) => a.address === value)?.id ?? "";
  return (
    <>
      {list.length > 1 && (
        <div className="field">
          <label htmlFor="work-place">Choose one of their addresses</label>
          <select id="work-place" value={picked} onChange={(e) => onChange(list.find((a) => a.id === e.target.value)?.address ?? "")}>
            <option value="">{value && !picked ? "The one typed below" : "None"}</option>
            {list.map((a) => (
              <option key={a.id} value={a.id}>{a.label}: {a.address.replace(/\s+/g, " ")}</option>
            ))}
          </select>
        </div>
      )}
      <TextArea label="Where the work is done (optional)" hint="Printed for the client to see. Never type gate codes here." rows={2} maxLength={ADDRESS_MAX} value={value} onChange={(e) => onChange(e.target.value)} autoComplete="off" />
    </>
  );
}
