-- The first two agents. Nothing here is approved knowledge: every entry waits for an admin.

insert into studio.businesses (name, slug, description, greeting, intents, lead_fields, links, ai_provider, ai_model) values
('Eat in Budget', 'eat-in-budget',
 'Eat in Budget is an online marketplace in Pakistan where customers order food and groceries from restaurants, home chefs and stores. Sellers register to open their own storefront.',
 'Assalam o Alaikum! Welcome to Eat in Budget. Are you ordering, or would you like to sell with us?',
 '[{"key":"customer_support","description":"A customer asking about ordering, delivery, payment or an existing order"},
   {"key":"new_seller","description":"Someone who wants to register as a new seller"},
   {"key":"existing_seller","description":"A registered seller who needs help"}]',
 '[{"key":"name","label":"Full name","required":true},
   {"key":"business_name","label":"Business name","required":true},
   {"key":"phone","label":"Phone number","required":true},
   {"key":"city","label":"City","required":true},
   {"key":"area","label":"Area","required":true},
   {"key":"category","label":"Business category","required":true},
   {"key":"social_links","label":"Social media links","required":false}]',
 '[{"label":"Website","url":"https://eatinbudget.com/"},
   {"label":"Seller registration","url":"https://eatinbudget.com/vendor-register/"}]',
 'anthropic', 'claude-haiku-5-5'),
('Visionaries', 'visionaries',
 'Visionaries sets up AI assistants for businesses.',
 'Assalam o Alaikum! Welcome to Visionaries. How can we help your business?',
 '[{"key":"service_enquiry","description":"A business asking about an AI assistant"},
   {"key":"existing_client","description":"A current client who needs help"}]',
 '[{"key":"name","label":"Full name","required":true},
   {"key":"business_name","label":"Business name","required":true},
   {"key":"phone","label":"Phone number","required":true},
   {"key":"need","label":"What they need","required":true}]',
 '[]', 'anthropic', 'claude-haiku-5-5');

insert into studio.knowledge_entries (business_id, topic, title, content, source, status, created_by)
select b.id, e.topic, e.title, e.content, e.source, e.status, 'setup'
from studio.businesses b, (values
  ('registration', 'Seller registration cost', 'Seller registration on Eat in Budget is free.', 'Provided by the business owner, 26 December 2026', 'pending'),
  ('commission', 'Free seller plan commission', 'The commission on the free seller plan is 12%.', 'Provided by the business owner, 26 December 2026', 'pending'),
  ('commission', 'Paid seller plan commission', 'Paid seller plans have 0% commission.', 'Provided by the business owner, 26 December 2026', 'pending'),
  ('ordering', 'Minimum order', 'The minimum order is Rs 250.', 'Provided by the business owner, 26 December 2026', 'pending'),
  ('delivery', 'Delivery charges', 'Delivery charges start from Rs 79.', 'Provided by the business owner, 26 December 2026', 'pending'),
  ('registration', 'Seller approval time', 'Seller approval is usually within 2 business days.', 'Provided by the business owner, 26 December 2026', 'pending'),
  ('registration', 'Who can sell', 'Seller categories include restaurants, home chefs, bakeries, grocery and frozen food.', 'Provided by the business owner, 26 December 2026', 'pending'),
  ('registration', 'What sellers get', 'Sellers receive their own storefront and dashboard.', 'Provided by the business owner, 26 December 2026', 'pending'),
  ('registration', 'Where to register', 'New sellers register at https://eatinbudget.com/vendor-register/', 'Provided by the business owner, 26 December 2026', 'pending'),
  ('ordering', 'How to order', 'Open https://eatinbudget.com/ and choose your location. Search for a dish or a store, add items to the cart and check out. Each order can contain items from one store only.', 'Summarized from eatinbudget.com, 26 December 2026', 'draft'),
  ('delivery', 'Delivery fee at checkout', 'The delivery fee for your address is shown at checkout before you place the order.', 'Summarized from the website delivery policy, 26 December 2026', 'draft'),
  ('cancellation', 'Cancelling an order', 'An order cannot be cancelled once preparation has started, unless Eat in Budget approves it.', 'Website terms. The refund policy words this differently, so choose one rule before approving.', 'draft'),
  ('refunds', 'Refund requests', 'Refund requests are reviewed case by case. Please share the order number, the item, the reason and photos if possible.', 'Summarized from the website refund policy, 26 December 2026', 'draft')
) as e (topic, title, content, source, status)
where b.slug = 'eat-in-budget';
