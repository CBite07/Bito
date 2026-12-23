import assert from "node:assert/strict";
import test from "node:test";
import { formatBrandFooter, resolveBrandConfig } from "../config/brand";
import {
    FEATURE_KEYS,
    isFeatureActive,
    isFeatureKilled,
    resolveFeatureConfig,
} from "../config/features";

test("brand config defaults to 바이토 with unofficial community bot disclaimer", () => {
    const brand = resolveBrandConfig({ env: {} });
    assert.equal(brand.name, "바이토");
    assert.equal(brand.isUnofficial, true);
    assert.equal(brand.showDisclaimerFooter, true);
    assert.match(brand.unofficialDisclaimer, /비공식/);
    assert.match(brand.colors.primary, /^#[0-9a-fA-F]{6}$/);
    const footer = formatBrandFooter(brand, "마지막 확인 2026-12-23");
    assert.ok(footer);
    assert.match(footer, /마지막 확인 2026-12-23/);
    assert.match(footer, /비공식/);
});

test("brand config switches bot identity to 대웅이 via config or env without code changes", () => {
    const fromConfig = resolveBrandConfig({
        configBrand: { name: "대웅이", colors: { primary: "#112233" } },
        env: {},
    });
    assert.equal(fromConfig.name, "대웅이");
    assert.equal(fromConfig.colors.primary, "#112233");

    const fromEnv = resolveBrandConfig({
        configBrand: { name: "바이토" },
        env: { BOT_NAME: "대웅이", BRAND_SHOW_DISCLAIMER_FOOTER: "true" },
    });
    assert.equal(fromEnv.name, "대웅이");
    assert.match(fromEnv.messages.startingOrStopping, /대웅이/);
    assert.match(fromEnv.messages.guildOnly, /대웅이/);
});

test("feature config supports all Phase 2 flags and gives Kill Switch highest precedence", () => {
    assert.deepEqual([...FEATURE_KEYS], ["meal", "assignments", "bus", "proactive_dm", "role_panel"]);

    const defaults = resolveFeatureConfig({ env: {} });
    assert.equal(isFeatureActive(defaults, "role_panel"), true);
    assert.equal(isFeatureActive(defaults, "meal"), false);
    assert.equal(isFeatureActive(defaults, "assignments"), false);
    assert.equal(isFeatureActive(defaults, "bus"), false);
    assert.equal(isFeatureActive(defaults, "proactive_dm"), false);

    // Enabling via config works unless kill switch is set
    const enabledMeal = resolveFeatureConfig({
        configFeatures: { meal: { enabled: true } },
        env: {},
    });
    assert.equal(isFeatureActive(enabledMeal, "meal"), true);
    assert.equal(isFeatureKilled(enabledMeal, "meal"), false);

    // Env kill switch immediately disables even when enabled in both config and env
    const killedMeal = resolveFeatureConfig({
        configFeatures: { meal: { enabled: true } },
        env: { FEATURE_MEAL: "true", KILL_SWITCH_MEAL: "true" },
    });
    assert.equal(isFeatureActive(killedMeal, "meal"), false);
    assert.equal(isFeatureKilled(killedMeal, "meal"), true);

    // Global external kill switch disables external adapters but preserves role_panel
    const killedExternal = resolveFeatureConfig({
        configFeatures: {
            meal: { enabled: true },
            bus: { enabled: true },
            assignments: { enabled: true },
            proactive_dm: { enabled: true },
            role_panel: { enabled: true },
        },
        env: { KILL_SWITCH_ALL_EXTERNAL: "true" },
    });
    assert.equal(isFeatureActive(killedExternal, "meal"), false);
    assert.equal(isFeatureActive(killedExternal, "bus"), false);
    assert.equal(isFeatureActive(killedExternal, "assignments"), false);
    assert.equal(isFeatureActive(killedExternal, "proactive_dm"), false);
    assert.equal(isFeatureActive(killedExternal, "role_panel"), true);
});
