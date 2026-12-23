# Fitness: workouts for gym members and trainers (plan, 2026-12-22)

**Status: built and tested 2026-12-22** (all four parts; see that day's session log in `docs/ROADMAP.md`). Not yet used in a real gym.

Owner, 2026-12-22: "Analyze trainerize. Read reviews is that something we could add to the fitness business part?", then "I do not want to copy it. I want to make the idea better", then "When the other session finished the list it's working on we can start this" (that list was finished the same day).

## What reviews of Trainerize say
Read: about 21 Trustpilot reviews (3.0 of 5 from 104) and a few on the App Store (4.9 from 71,000 ratings). Capterra, G2 and Software Advice blocked reading; only search summaries seen.
- Liked: everything in one place, seeing progress, accountability to a trainer.
- Complaints: workouts not saved, slow support, hard to cancel, paid add-ons, slow program building, weak exercise library, generic meal plans.

## The idea
1. Scan and go: a QR code on each machine shows how to use it, what the member lifted last time, and logs the set. Works without a trainer.
2. "This hurts": tap the sore spot on the body map; offers a swap the trainer approved; the trainer is told.
3. Training and recovery together: with the client's OK, a short note between massage therapist and trainer on the same team. Separate businesses need their own signed permission.
4. Programs in minutes: AI drafts from the trainer's own exercises; the trainer approves. No client names or health details to the AI.
5. Who's slipping away: missed check-ins, cancelled sessions and skipped workouts in one list, with a message ready to send.
6. Never loses a workout: each set saves at once, also with no signal, and sends later.
7. No add-on fees, easy to cancel, no download.

Skipped for now: meal plans; Apple Watch and Apple Health (need an App Store app).

## Keep in mind
- Workouts tied to a person, weight, measurements, injuries, sore spots and photos: encrypted, audited, never in logs, links, emails or AI prompts. QR codes on machines name the machine only, never a person.
- Exercise videos: the business's own or YouTube links are free. MuscleWiki API: $10 to $199.99 a month; its videos can't be stored, its branding must stay, and it must be credited in the terms or privacy policy.

## Owner's answers (2026-12-22)
- **For:** members on their own and trainers with clients, both in the first build.
- **Machine page:** how to use it, their last workout on it, log sets (saved right away, also with no signal), report it broken.
- **Pictures and videos:** the business's own (video files since 2026-12-23, 1 minute each) and YouTube links; a written exercise list comes with the app.
- **On the Schedule (2026-12-23):** a Workouts link, videos waiting for an answer, a Workouts button on a trained client's visit, and weekly time set aside to answer videos.
- **This hurts:** tell staff and offer a swap the business approved.
- **Who can use it:** active members, plus any client a trainer gives a program to, even without a membership.
- **Who sees it:** the person's trainer and the owner. Other staff see only broken machines. With no trainer, "This hurts" goes to the owner and managers.
- **Programs:** build by hand and reuse; AI writes a draft the trainer approves; the trainer logs during a session; ready-made starter programs.
- **Progress:** strength and personal bests, body weight and measurements, goals, progress photos (seen by the member and whoever they allow).
- **Signing in:** a code by email, once per phone. Or from the client portal with no second code (owner, 2026-12-23), signed in only as long as the portal. Without signing in: how to use the machine and report it broken.
- **Under 18:** workouts and programs yes; no progress photos or body measurements.
- **When they leave:** look and download but not add, for 1 year; picks up again if they come back; then deleted.
- **Also in this build:** who's slipping away, massage and trainer notes (client's OK), weekly check-in.
