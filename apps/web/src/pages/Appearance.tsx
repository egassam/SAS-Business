import { useState } from "react";
import { PageTitle } from "../components/PageTitle";
import { getTheme, setTheme, type ThemeChoice } from "../lib/theme";

const CHOICES: { id: ThemeChoice; label: string; hint: string }[] = [
  { id: "auto", label: "Match my phone", hint: "Light or dark, the same as this phone or computer is set to." },
  { id: "light", label: "Light", hint: "Always light, even when the phone is in dark mode." },
  { id: "dark", label: "Dark", hint: "Always dark, even when the phone is in light mode." },
];

export function Appearance() {
  const [choice, setChoice] = useState<ThemeChoice>(getTheme);
  return (
    <div className="stack">
      <PageTitle>Light or dark</PageTitle>
      <p className="hint">
        This is saved on this phone or computer only, so everyone on the team can choose their own. It also covers the booking, intake and payment pages
        opened here.
      </p>
      <fieldset className="stack" style={{ gap: "0.5rem" }}>
        <legend className="legend">How the app looks</legend>
        {CHOICES.map((c) => (
          <label key={c.id} className="choice">
            <input
              type="radio"
              name="theme"
              checked={choice === c.id}
              onChange={() => {
                setChoice(c.id);
                setTheme(c.id);
              }}
            />
            <span>
              <strong>{c.label}</strong>
              <span className="hint">{c.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
    </div>
  );
}
