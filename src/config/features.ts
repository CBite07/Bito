import { z } from "zod";

export const FEATURE_KEYS = [
    "meal",
    "assignments",
    "bus",
    "proactive_dm",
    "role_panel",
] as const;

export type FeatureKey = (typeof FEATURE_KEYS)[number];

const EXTERNAL_ADAPTER_FEATURES: ReadonlySet<FeatureKey> = new Set([
    "meal",
    "assignments",
    "bus",
    "proactive_dm",
]);

const DEFAULT_ENABLED: Record<FeatureKey, boolean> = {
    meal: false,
    assignments: false,
    bus: false,
    proactive_dm: false,
    role_panel: true,
};

const featureFlagInputSchema = z.object({
    enabled: z.boolean().optional(),
    killSwitch: z.boolean().optional(),
}).strict();

export const featuresConfigInputSchema = z.object({
    meal: featureFlagInputSchema.optional(),
    assignments: featureFlagInputSchema.optional(),
    bus: featureFlagInputSchema.optional(),
    proactive_dm: featureFlagInputSchema.optional(),
    role_panel: featureFlagInputSchema.optional(),
}).strict();

export type FeaturesConfigInput = z.infer<typeof featuresConfigInputSchema>;

export type FeatureState = {
    enabled: boolean;
    killSwitch: boolean;
};

export type FeatureConfig = Record<FeatureKey, FeatureState>;

export class FeatureDisabledError extends Error {
    public readonly feature: FeatureKey;
    public readonly reason: "disabled" | "kill_switch";

    constructor(feature: FeatureKey, reason: "disabled" | "kill_switch") {
        super(
            reason === "kill_switch"
                ? `기능(${feature})이 Kill Switch에 의해 즉시 차단되어 있습니다.`
                : `기능(${feature})이 비활성화되어 있습니다.`,
        );
        this.name = "FeatureDisabledError";
        this.feature = feature;
        this.reason = reason;
    }
}

function parseOptionalBool(value: string | undefined): boolean | undefined {
    if (value === undefined) return undefined;
    const normalized = value.trim().toLowerCase();
    if (normalized === "true" || normalized === "1" || normalized === "yes") return true;
    if (normalized === "false" || normalized === "0" || normalized === "no") return false;
    return undefined;
}

export function resolveFeatureConfig(options: {
    configFeatures?: FeaturesConfigInput;
    env?: NodeJS.ProcessEnv;
} = {}): FeatureConfig {
    const env = options.env ?? process.env;
    const cfg = options.configFeatures ?? {};
    const killAllExternal = parseOptionalBool(env.KILL_SWITCH_ALL_EXTERNAL) === true;

    const result = {} as FeatureConfig;
    for (const key of FEATURE_KEYS) {
        const upper = key.toUpperCase();
        const envEnabled = parseOptionalBool(env[`FEATURE_${upper}`]);
        const envKill = parseOptionalBool(env[`KILL_SWITCH_${upper}`]);
        const configEntry = cfg[key];

        const enabled = envEnabled ?? configEntry?.enabled ?? DEFAULT_ENABLED[key];
        const killSwitch =
            envKill === true ||
            (killAllExternal && EXTERNAL_ADAPTER_FEATURES.has(key)) ||
            (envKill === undefined && configEntry?.killSwitch === true);

        result[key] = { enabled, killSwitch };
    }
    return result;
}

export function isFeatureKilled(config: FeatureConfig, key: FeatureKey): boolean {
    return config[key].killSwitch;
}

export function isFeatureActive(config: FeatureConfig, key: FeatureKey): boolean {
    const state = config[key];
    return state.enabled && !state.killSwitch;
}

export function assertFeatureActive(config: FeatureConfig, key: FeatureKey): void {
    const state = config[key];
    if (state.killSwitch) {
        throw new FeatureDisabledError(key, "kill_switch");
    }
    if (!state.enabled) {
        throw new FeatureDisabledError(key, "disabled");
    }
}
