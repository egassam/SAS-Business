# Setting up No SAS Business in Meta (Facebook and Instagram posting)

No SAS Business has one Meta app for every business. You make it once; each business then connects its own Page with one button.

Written 2026-12-17. Meta changes its screens often: where a step says "if you see …", use that instead.

## Which account is which (owner asked 2026-12-17)
- **The Meta app belongs to No SAS Business** (the software). Make it with your own Facebook login. In step 2, pick No SAS Business's business portfolio if it has one, never BCS Wellness's. Business verification in step 7 is for No SAS Business, the company that owns the app.
- **The Page and Instagram you connect belong to the business doing the posting.** For BCS Wellness posts: sign in to No SAS Business as BCS Wellness and connect BCS Wellness's Facebook Page and Instagram in step 6. No SAS Business needs no Instagram of its own for this, unless you want to post as No SAS Business. Then connect No SAS Business's own Page and Instagram from the No SAS Business business in the app.
- "Before you start" below is about the Page you connect (BCS Wellness for your first test).

## Before you start
- Use the Facebook account that is an admin of your business's Facebook Page.
- Your Instagram must be a **professional** account (Business or Creator) **linked to that Facebook Page**. In the Instagram app: Profile → menu → Settings → Account type and tools → Switch to professional account. Then on Facebook: your Page → Settings → Linked accounts → Instagram → Connect.

## Step 1: Make a Meta developer account (once)
1. Go to https://developers.facebook.com/ and tap **Get Started** (or **Log in**) at the top right.
2. Sign in with your Facebook account, accept the terms, confirm your phone or email, and pick **Developer** as your role if asked.

## Step 2: Create the app
1. Go to https://developers.facebook.com/apps/creation/
2. **App details:** App name `No SAS Business`; contact email: your business email. **Next**.
3. **Use cases:** scroll to the bottom and pick **Other**. **Next**.
   - On the next screen, **Select an app type**: pick **Business**. **Next**.
   - If you see no "Other" or no app types: pick **Manage everything on your Page**, then stop and tell Claude. That kind of app may need a small change in No SAS Business's sign-in button (noted in ROADMAP).
4. **Business:** pick your business portfolio if you have one. If not, pick **I don't want to connect a business portfolio yet**. **Next** / **Create app**. Enter your Facebook password if asked.

## Step 3: Add Facebook sign-in and the return address
1. In the app's dashboard, left menu: **Add product** (or **Products**). Find **Facebook Login for Business** (or **Facebook Login**) and tap **Set up**.
2. Left menu: **Facebook Login for Business → Settings** (or **Facebook Login → Settings**).
3. Make sure **Client OAuth login** and **Web OAuth login** are **Yes**.
4. In **Valid OAuth Redirect URIs**, enter exactly:
   `https://app.nosasbusiness.com/marketing/social/return`
5. **Save changes** at the bottom.
6. Also add **Instagram** from **Add product**, if it's offered (it may be named **Instagram Graph API**). If you only see "Instagram API with Instagram Login", skip it: No SAS Business uses Facebook's sign-in for Instagram.

## Step 4: Fill in the app's basic settings
Left menu: **App settings → Basic**.
- **App icon:** upload `docs/brand/no-sas-business-mark-512.jpg` (the 1024 one was too big).
- **Privacy policy URL:** `https://app.nosasbusiness.com/privacy`
- **Terms of service URL:** `https://app.nosasbusiness.com/terms`
- **Category:** Business and pages.
- **App domains:** `app.nosasbusiness.com`
- **User data deletion:** choose **Data deletion callback URL** and enter `https://app.nosasbusiness.com/api/webhooks/meta/data-deletion`. (If it asks for an instructions URL instead: `https://app.nosasbusiness.com/data-deletion`.)
- **Save changes**.
- On the same page, copy the **App ID** and tap **Show** next to **App Secret** to copy it (Facebook asks for your password).

## Step 5: Put the keys into No SAS Business
1. Open https://app.nosasbusiness.com/admin (signed in as the platform owner).
2. Find **Facebook and Instagram posting**. Paste the **App ID** and the **App Secret**. **Save**.
3. It should say "Saved. Businesses can connect Facebook and Instagram."

## Step 6: Connect your own Page and test
While the app is in development mode, only people with a role on the app can connect. You are its admin, so your own Page works right away.
1. Open https://app.nosasbusiness.com/marketing/social (Marketing → Facebook and Instagram).
2. Tap **Connect**, sign in with Facebook, and allow every Page, Instagram account and permission it asks for.
3. Choose your Page. It should show your Page and your Instagram account as connected.
   - If the business's Instagram isn't in Facebook's list, it isn't linked to the business's Facebook Page (being a professional account isn't enough). Close Facebook's window; in the Instagram app (as that business): Profile → Edit profile → Public business information → Page → Connect existing Page → pick the Page. Then tap Connect again.
   - If Instagram's Page option doesn't list the Page, link it from Facebook instead: switch to the Page's profile → Settings & privacy → Settings → Linked accounts → Instagram → Connect account (log in with the business's Instagram). Or https://business.facebook.com/settings → Accounts → Instagram accounts → Add, then Pages → the Page → Connected assets. When tapping Connect again, if Facebook skips the lists, tap Edit settings (or Edit previous settings).
   - "System unavailable" in the Facebook app's Linked accounts is Facebook's own error, common right after an Instagram account is switched to professional. Try Meta Business Suite in a phone browser with Desktop site on (https://business.facebook.com/latest/settings → pick the Page → Instagram → Connect account), or wait a few hours and try again.
4. In the post planner, make a test post and choose **Post now**. Check it on Facebook and Instagram, then delete it there if you like.
5. To let your wife or staff connect a Page before Meta approves the app: app dashboard → **App roles → Roles → Add people** → **Testers**, enter their Facebook name. They accept the invite at https://developers.facebook.com/requests/

## Step 7: Let other businesses connect (Meta's approval)
Only needed for businesses whose people have no role on your app. Checked against Meta's App Review pages on 2026-12-18. Use a computer (or Desktop site on the phone's browser); the dashboard is hard to use on a phone. Your app: https://developers.facebook.com/apps/2478625432907798/

### 7.1 Business verification (start first: it can take days)
1. App dashboard → **App settings → Basic** → scroll to **Verification** → **Start verification** (it opens your business portfolio, nosasbusiness, in Business settings). You must be an admin of that portfolio.
2. Enter the business's **legal name, address, phone and website** exactly as they appear on your documents.
3. Upload one document that shows the legal name (and address): a business license, articles of organization, EIN letter (IRS CP 575 or 147C), or a utility or bank statement in the business's name.
4. Meta may confirm by email, phone or a domain check. For a domain check, it gives a TXT record to add to the domain's DNS.
5. Wait for "Verified". Meta's guide: https://www.facebook.com/business/help/2058515294227817

### 7.2 Make one recent call for each permission
Meta greys out **Request advanced access** until it has seen a successful call for that permission in the last 30 days (it shows up within 2 days). Your posts already made most of them. To be sure:
1. Open https://developers.facebook.com/tools/explorer/
2. **Meta App:** NoSASBusiness. **User or Page:** User Token. Under **Permissions** add `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `business_management`, `instagram_basic`, `instagram_content_publish`. Tap **Generate Access Token** and allow everything.
3. In the box, run `me/accounts?fields=id,name,instagram_business_account{id,username}` (Submit). Then run `me/businesses`.
4. Make one real post from No SAS Business to Facebook and Instagram (Post now). That covers posting.
5. After 30 days without a call, do it again before submitting.

### 7.3 A sign-in for Meta's reviewers
Reviewers need to sign in to No SAS Business. Don't give them your own sign-in.
1. Make an email address just for this (for example a new Gmail).
2. In a private browser window, sign up at https://app.nosasbusiness.com with that email. Business name "Meta Review Demo"; choose a type that **isn't** health care (for example Salon), so no emailed two-step code is asked.
3. Add a few fake clients and one design. Leave Facebook and Instagram not connected (the reviewer connects their own test Page).
4. It's on the 30-day trial; Meta usually answers within a week. If review runs longer, tell Claude so the account isn't locked as unpaid.

### 7.4 The screen recording (one video works for all six)
Record on a computer, English, screen 1440 wide or less, no sound. Start signed out of Facebook and of No SAS Business.
1. Open https://app.nosasbusiness.com and sign in with the reviewer account.
2. Marketing → **Facebook and Instagram** → **Connect**.
3. Facebook's sign-in: sign in, allow the Pages, the Instagram account and every permission (keep these screens in the video).
4. Choose the Page. Show it connected with the Instagram account.
5. Marketing → **Post planner** → new post: caption, a picture, show **What it will look like**, tick Facebook and Instagram, **Save post**.
6. **Post or schedule** → **Post now** → "Posted to Facebook and Instagram."
7. Open the Facebook Page and the Instagram profile and show the new post on each.
Tip: a phone screen recording also works but is harder for reviewers to read.

### 7.5 Fill in the request
1. App dashboard → **App Review → Permissions and features**. For each of the six permissions above, tap **Request advanced access**, then **Continue the request**.
2. **Data handling questions** (if asked): No SAS Business doesn't sell or share Meta data; it keeps only the Page and Instagram ids, names and sign-in tokens, encrypted, to post for the business; they're deleted on Disconnect or a deletion request. Data processors: Amazon Web Services (hosting).
3. **Complete app settings:** App icon, Privacy policy (`https://app.nosasbusiness.com/privacy`), **App purpose: Clients**, Category, Primary contact (your email).
4. **App verification:** "Can users sign in with Facebook?" Yes. In the access box, paste:
   > Go to https://app.nosasbusiness.com and sign in with email: [reviewer email], password: [reviewer password]. No code is asked for this test business. Then open Marketing → Facebook and Instagram → Connect and sign in with your test Facebook account that manages a Page (and an Instagram professional account linked to it). Choose the Page. Then Marketing → Post planner → New post: write a caption, choose a picture, tick Facebook and Instagram, Save post, then Post or schedule → Post now. The post appears on the Page and on Instagram.
5. For each permission, paste its own text and upload the video:
   - **pages_show_list:** "No SAS Business is software for small businesses (salons, spas, studios). The owner connects their business's Facebook Page so they can post to it from our post planner. We use pages_show_list to list the Pages the person manages so they can choose which one to connect. The list is shown once, on our Connect screen; only the chosen Page is kept."
   - **pages_read_engagement:** "After the owner chooses their Page, we read the Page's id and name and its Page access token, so we can show which Page is connected and post to it. We don't read followers, comments or insights."
   - **pages_manage_posts:** "Business owners plan posts in our post planner (caption, a picture designed in our design studio, links to their booking or gift certificate pages) and post them to their own Page now or at a scheduled time. We use pages_manage_posts only to publish those posts (photo posts, text posts, and link posts whose picture opens the business's page) when the owner taps Post now or at the time they chose. We don't edit or delete posts on the Page."
   - **business_management:** "Many small businesses own their Page through a business portfolio. Without business_management, such Pages don't appear in the list returned to the owner, so they can't connect the Page to post to it. We use it only so those Pages are listed on our Connect screen; we don't read or change anything else in the business portfolio."
   - **instagram_basic:** "The owner's Instagram professional account is linked to their Page. We read its id and username to show which Instagram account is connected and to post to it. We don't read their media, followers or messages."
   - **instagram_content_publish:** "Business owners post the same planned post to Instagram: the picture from our design studio as a photo post with the caption (web addresses become 'link in bio'). We use instagram_content_publish only to publish that photo post to the business's own Instagram feed when the owner taps Post now or at the time they chose."
6. **Submit for review** and accept the terms. Meta says to expect a decision within a week, by email and in the dashboard.

### 7.6 After approval
1. At the top of the app dashboard switch **App mode** from **Development** to **Live**.
2. Any test posts made while in development become visible to everyone (delete any you don't want).
3. Tell Claude; other businesses can now connect. If a permission is refused, send Claude Meta's message.

## Meta's own guides
- Creating an app: https://developers.facebook.com/docs/development/create-an-app/
- App roles: https://developers.facebook.com/docs/development/build-and-test/app-roles
- App Review: https://developers.facebook.com/docs/app-review
- Business verification: https://developers.facebook.com/docs/development/release/business-verification
- Posting to Pages: https://developers.facebook.com/docs/pages-api/getting-started
- Instagram with Facebook sign-in: https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/
