-- Published prices, checked on 2026-12-26. Update these rows when a provider changes its prices.
insert into studio.ai_models
  (provider, model, label, input_usd, cached_input_usd, cache_write_usd, output_usd, verified_on, source_url) values
  ('anthropic', 'claude-haiku-5-5', 'Claude Haiku 5.5 (most economical)', 0.10, 0.01, 0.125, 0.50, '2026-12-26', 'https://platform.claude.com/docs/en/about-claude/pricing'),
  ('anthropic', 'claude-sonnet-5-6', 'Claude Sonnet 5.6 (stronger)', 2.00, 0.10, 2.50, 10.00, '2026-12-26', 'https://platform.claude.com/docs/en/about-claude/pricing'),
  ('openai', 'gpt-6-luna', 'GPT-6 Luna (most economical)', 0.10, 0.01, 0.10, 0.50, '2026-12-26', 'https://developers.openai.com/api/docs/pricing'),
  ('openai', 'gpt-6.1-terra', 'GPT-6.1 Terra (stronger)', 1.00, 0.05, 1.00, 5.00, '2026-12-26', 'https://developers.openai.com/api/docs/pricing');

insert into studio.messaging_rates (provider, usd_per_reply, free_per_month, verified_on, source_url, note) values
  ('meta', 0.0150, 1000, '2026-12-26', 'https://360dialog.com/blog/whatsapp-service-message-charging-october-2026/',
   'Pakistan service message rate as reported by 360dialog. The 1,000 free replies come from Meta''s pricing page. Confirm the rate on Meta''s own rate card.'),
  ('dialog360', 0.0150, 1000, '2026-12-26', 'https://360dialog.com/blog/whatsapp-service-message-charging-october-2026/',
   'Meta message charge only. 360dialog subscription fees are not included.');
