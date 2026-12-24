-- Every part of the app under the business type it belongs to (owner, 2026-12-24). New parts in menu_off: training,
-- soap, statements; and "intake" off now also means clients aren't asked for the health history and consent.

-- Turned off before today, when off only hid the settings, but in use: back on, so nothing in use stops.
UPDATE businesses b SET menu_off = array_remove(menu_off, 'intake')
 WHERE 'intake' = ANY(menu_off) AND (healthcare OR hipaa OR EXISTS (SELECT 1 FROM intake_forms f WHERE f.business_id = b.id AND f.kind IN ('health_history','consent')));

-- Not a health business, and never used them: the health parts are off (they were asking a store's or salon's
-- customers for a health history).
UPDATE businesses b SET menu_off = array_append(menu_off, 'intake')
 WHERE NOT 'intake' = ANY(menu_off) AND NOT healthcare AND NOT hipaa
   AND NOT EXISTS (SELECT 1 FROM intake_forms f WHERE f.business_id = b.id AND f.kind IN ('health_history','consent'))
   AND NOT EXISTS (SELECT 1 FROM intake_requests r WHERE r.business_id = b.id AND r.source = 'staff');
UPDATE businesses b SET menu_off = array_append(menu_off, 'soap')
 WHERE NOT healthcare AND NOT hipaa AND NOT EXISTS (SELECT 1 FROM soap_notes n WHERE n.business_id = b.id);
UPDATE businesses SET menu_off = array_append(menu_off, 'statements') WHERE NOT healthcare AND NOT hipaa;

-- Personal training forms: where the gym parts are, or a service already uses them.
UPDATE businesses b SET menu_off = array_append(menu_off, 'training')
 WHERE 'memberships' = ANY(menu_off) AND NOT EXISTS (SELECT 1 FROM services s WHERE s.business_id = b.id AND s.training);
