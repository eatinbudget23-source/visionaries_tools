select cron.schedule('studio-purge', '37 3 * * *', 'select studio.purge_old_data()');
