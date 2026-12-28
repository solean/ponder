// Build temporary Icon Composer documents from the same palette as Settings.
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CHART_THEME_TOKENS } from "../web/src/lib/chartTheme";
import { COLOR_SCHEMES, THEME_COLORS } from "../web/src/lib/theme";

const template = join(import.meta.dir, "../build/icon-source/Ponder.icon");
for (const scheme of COLOR_SCHEMES) {
  for (const mode of ["light", "dark"] as const) {
    const name = `${scheme}-${mode}` as const;
    const directory = join(process.argv[2], name + ".icon");
    cpSync(template, directory, { recursive: true });
    const file = join(directory, "icon.json");
    const icon = JSON.parse(readFileSync(file, "utf8"));
    const rgb = THEME_COLORS[scheme][mode].slice(1).match(/../g)!;
    icon.fill.solid = "srgb:" + rgb.map(c => (parseInt(c, 16) / 255).toFixed(5)).join(",") + ",1.00000";
    writeFileSync(file, JSON.stringify(icon));
    const orbs = join(directory, "Assets/orbs.svg");
    const svg = readFileSync(orbs, "utf8");
    writeFileSync(orbs, svg.replace(/fill="#[\da-f]{6}"/i, `fill="${CHART_THEME_TOKENS[name].accent}"`));
  }
}
