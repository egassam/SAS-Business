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
- **App icon:** upload `docs/brand/no-sas-business-mark-1024.png`.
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
Only needed for businesses whose people have no role on your app.
1. **Business verification:** app dashboard → **App settings → Basic → Verification → Start verification** (it opens Business Manager). You need the business's legal name, address, phone, website and a document such as a business license, EIN letter or utility bill. Meta's guide: https://www.facebook.com/business/help/2058515294227817
2. **Before asking for review:** make sure step 4's User data deletion is filled in, and in **Facebook Login for Business → Settings**, put the same address `https://app.nosasbusiness.com/api/webhooks/meta/data-deletion` in **Data Deletion Request URL** and save. The privacy policy already covers Facebook and Instagram (built 2026-12-17), and https://app.nosasbusiness.com/data-deletion explains how to delete the data.
3. **App Review:** left menu **App Review → Permissions and features**. Ask for **Advanced Access** to:
   `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `business_management`, `instagram_basic`, `instagram_content_publish`.
   For each, Meta asks how it's used and for a short screen recording. Record on the phone: Connect → choose a Page → make a post → Post now → the post on Facebook and Instagram.
4. Submit. Meta answers by email and in the dashboard; it can take days or weeks.
5. When approved, at the top of the app dashboard switch **App mode** from **Development** to **Live**.

## Meta's own guides
- Creating an app: https://developers.facebook.com/docs/development/create-an-app/
- App roles: https://developers.facebook.com/docs/development/build-and-test/app-roles
- App Review: https://developers.facebook.com/docs/app-review
- Business verification: https://developers.facebook.com/docs/development/release/business-verification
- Posting to Pages: https://developers.facebook.com/docs/pages-api/getting-started
- Instagram with Facebook sign-in: https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/
