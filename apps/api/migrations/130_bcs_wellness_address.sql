-- BCS Wellness's address (owner, 2026-12-21: "Please put 923 Westport place suite 210, Manhattan, KS 66502 into
-- all emails to clients"). Every client email now ends with the business's name and the address on its business
-- page settings (More, Business page); this fills it in for BCS Wellness when it's empty there. It also goes in
-- the "Add to calendar" file and on the business page when that page is on.
UPDATE businesses
   SET page = jsonb_set(page, '{address}', to_jsonb('923 Westport Place, Suite 210
Manhattan, KS 66502'::text))
 WHERE (name = 'BCS Wellness' OR display_name = 'BCS Wellness')
   AND COALESCE(btrim(page->>'address'), '') = '';
