/** "Remember this device": skips the emailed code on this browser for 30 days. Only for a device you alone use. */
export function RememberDevice(props: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="choice">
      <input type="checkbox" checked={props.checked} onChange={(e) => props.onChange(e.target.checked)} />
      <span>
        <strong>Remember this device for 30 days</strong>
        <span className="hint">You will not need a code here when you sign in. Leave this off on a shared computer.</span>
      </span>
    </label>
  );
}
