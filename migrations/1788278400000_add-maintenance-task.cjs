/* eslint-disable camelcase */
exports.shorthands = undefined;

exports.up = (pgm) => {
    pgm.createTable("MaintenanceTask", {
        key: { type: "text", primaryKey: true },
        completedAt: { type: "timestamptz", notNull: true, default: pgm.func("NOW()") },
        details: { type: "jsonb", notNull: true, default: pgm.func("'{}'::jsonb") },
    });
};

exports.down = (pgm) => {
    pgm.dropTable("MaintenanceTask", { ifExists: true });
};
