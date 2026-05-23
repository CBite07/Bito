module.exports = {
    apps: [
        {
            name: 'Bito-bot',
            script: 'scripts/start-bot.sh',
            interpreter: 'bash',
            instances: 1,
            exec_mode: 'fork',
            autorestart: true,
            max_memory_restart: '220M',
            stop_exit_codes: [78],
            watch: false,
            time: true,
            env: {
                NODE_ENV: 'production',
                DEPLOY_COMMANDS_ON_BOOT: 'true',
                REGISTER_COMMANDS_ON_BOOT: 'false',
                DISCORD_COMMAND_SCOPE: 'guild',
            }
        },
    ],
};
