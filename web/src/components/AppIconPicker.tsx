import { COLOR_SCHEMES, SCHEME_LABELS, type ThemeMode } from "../lib/theme";
import type { AppIconAppearance } from "../lib/types";
import { SettingRow } from "./SettingRow";

const images = import.meta.glob<string>("../assets/app-icons/*.png", { eager: true, import: "default" });

function themedIcons(mode: ThemeMode) {
  return COLOR_SCHEMES.map(scheme => ({
    value: `${scheme}-${mode}` as const,
    label: SCHEME_LABELS[scheme],
  }));
}

const rows = [
  { name: "Light", icons: themedIcons("light") },
  { name: "Dark", icons: themedIcons("dark") },
  { name: "Classic", icons: [
    { value: "white", label: "White" },
    { value: "blue", label: "Blue" },
    { value: "charcoal", label: "Charcoal" },
  ] },
] as const;

/** The Appearance row that picks the Dock icon. */
export function AppIconPicker({ value, onChange }: {
  value: AppIconAppearance;
  onChange: (value: AppIconAppearance) => void;
}) {
  return (
    <SettingRow
      label={<span id="settings-app-icon-label">App icon</span>}
      help={<span id="settings-app-icon-help">Changes the Dock icon while Ponder is running. Your choice stays the same when you switch themes.</span>}
    >
      <div className="settings-icons" role="radiogroup" aria-labelledby="settings-app-icon-label"
        aria-describedby="settings-app-icon-help">
        {rows.map(({ name, icons }) => (
          <div key={name} className="settings-icon-row">
            <span>{name}</span>
            {icons.map((option) => (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-label={`${option.label} ${name}`}
                aria-checked={value === option.value}
                className={`settings-swatch settings-swatch--icon${value === option.value ? " is-active" : ""}`}
                onClick={() => onChange(option.value)}
              >
                <img src={images[`../assets/app-icons/${option.value}.png`]} width="36" height="36" alt="" />
                {option.label}
              </button>
            ))}
          </div>
        ))}
      </div>
    </SettingRow>
  );
}
