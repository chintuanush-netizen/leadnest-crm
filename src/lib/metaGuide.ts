/** Plain-text setup guide the CRM owner copies and sends to whoever runs their Meta ads. */
export const META_RESULTS_GUIDE = `Leadnest CRM → Meta "Conversion leads" setup (about 20 min, no coding)

WHAT IT DOES
Our CRM sends each Meta lead's result back to Meta: Lead, Qualified, Site Visit Scheduled, Site Visit Done, Booked. With the "Conversion leads" goal, Meta then looks for people likely to qualify and visit, not just fill the form.

IS IT READY? (Meta's guidance)
• Instant Form (lead form) campaigns on Facebook/Instagram
• About 200–250+ Meta leads a month
• Sales team updates lead statuses in the CRM every day
• The chosen stage happens within 28 days, for 1%–40% of leads
Not there yet? Still do steps 1–4 so Meta builds up history.

STEP 1 – Create a CRM dataset (needs Business admin)
Meta Events Manager → Connect data sources → CRM → Connect → Create new dataset (e.g. "Leadnest CRM – <company>"). Use a new dataset, not the website pixel. If asked how to connect, choose the manual / Conversions API option.

STEP 2 – Copy the Dataset ID and token
Open the dataset → Settings → copy the Dataset ID. In the same page, Conversions API → Generate access token → copy it. Keep the token private.

STEP 3 – Connect in Leadnest CRM (owner/admin login)
Lead sources → "Send results back to Meta" → Set up → paste Dataset ID + token → keep the suggested stages → Connect (it shows "Live") → click "Send last 7 days".

STEP 4 – Check it works
Events Manager → dataset → Test events → copy the test code → in the CRM card click Edit, paste it as "Test event code", save → change a Meta lead's status → the event shows in Test events. Then Edit again, clear the code and save.

STEP 5 – Let Meta check the data (1–2 days)
Open the dataset in Events Manager, confirm the stage order (Lead → Qualified → Site Visit Scheduled → Site Visit Done → Booked) and check Diagnostics.

STEP 6 – Create the campaign
Ads Manager → + Create → Leads → ad set: Conversion location = Instant forms → Optimisation for ad delivery = Conversion leads. Use the same lead form. Start with the "Qualified" stage; move to "Site Visit Scheduled" once visits are regular (about 5%+ of leads). Keep the old campaign running at first; give the new one 2–4 weeks before judging. Judge on cost per qualified lead / site visit, not cost per lead.

SHARED WITH META
Meta's lead ID, phone and email encrypted (SHA-256), the stage and time. No names, budgets or notes.

Questions: contact@leadnestmarketingco.com`;
