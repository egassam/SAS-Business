import { AgreementPage } from "./pages/AgreementPage";
import { LockScreen } from "./pages/LockScreen";
import { JoinPage } from "./pages/JoinPage";
import { MembershipJoinPage } from "./pages/MembershipJoinPage";
import { MemberPage } from "./pages/MemberPage";
import { MembershipJoinLink } from "./pages/MembershipJoinLink";
import { Team } from "./pages/Team";
import { Mileage } from "./pages/Mileage";
import { Books } from "./pages/Books";
import { BankConnect } from "./pages/BankConnect";
import { BankReport } from "./pages/BooksBank";
import { IntakeFormView } from "./pages/IntakeFormView";
import { IntakePage } from "./pages/IntakePage";
import { IntakeSettingsPage } from "./pages/IntakeSettingsPage";
import { StatementSettings } from "./pages/StatementSettings";
import { Accounting } from "./pages/Accounting";
import { InvoiceAging } from "./pages/InvoiceAging";
import { Marketing } from "./pages/Marketing";
import { Social, SocialReturn } from "./pages/Social";
import { Planner } from "./pages/Planner";
import { BusinessPageSettings } from "./pages/BusinessPageSettings";
import { PublicBusinessPage } from "./pages/PublicBusinessPage";
import { Campaigns } from "./pages/Campaigns";
import { CampaignEditor } from "./pages/CampaignEditor";
import { Designs } from "./pages/Designs";
import { DesignEditor } from "./pages/DesignEditor";
import { Invoices } from "./pages/Invoices";
import { InvoiceEdit } from "./pages/InvoiceEdit";
import { InvoiceView } from "./pages/InvoiceView";
import { ClientEstimatePage } from "./pages/ClientEstimatePage";
import { EstimateEdit } from "./pages/EstimateEdit";
import { Estimates } from "./pages/Estimates";
import { EstimateView } from "./pages/EstimateView";
import { Expenses } from "./pages/Expenses";
import { Report } from "./pages/Report";
import { Navigate, Route, Routes, useLocation } from "react-router";
import { Layout } from "./components/Layout";
import { useSession } from "./lib/session";
import { Account } from "./pages/Account";
import { Activity } from "./pages/Activity";
import { YourData } from "./pages/YourData";
import { EmergencyAccess } from "./pages/EmergencyAccess";
import { ClosedBusiness } from "./pages/ClosedBusiness";
import { currentBusinessSummary } from "./lib/business";
import { Availability } from "./pages/Availability";
import { CalendarSync } from "./pages/CalendarSync";
import { Rooms } from "./pages/Rooms";
import { Levels } from "./pages/Levels";
import { Beauty } from "./pages/Beauty";
import { Lessons, StudentLessonsPage } from "./pages/Lessons";
import { LessonVisit } from "./pages/LessonVisit";
import { Payroll } from "./pages/Payroll";
import { Hr } from "./pages/Hr";
import { HrDocuments } from "./pages/HrDocuments";
import { HrNew } from "./pages/HrNew";
import { HrPacket } from "./pages/HrPacket";
import { HrPacketPage } from "./pages/HrPacketPage";
import { HrOffer } from "./pages/HrOffer";
import { HrOfferEdit } from "./pages/HrOfferEdit";
import { HrOfferPage } from "./pages/HrOfferPage";
import { PayrollPerson } from "./pages/PayrollPerson";
import { TaxTables } from "./pages/TaxTables";
import { PayRun } from "./pages/PayRun";
import { PayStub } from "./pages/PayStub";
import { Ads } from "./pages/Ads";
import { AdEditor } from "./pages/AdEditor";
import { VisitPage } from "./pages/VisitPage";
import { WaitlistOfferPage } from "./pages/WaitlistOfferPage";
import { Waitlist } from "./pages/Waitlist";
import { Openings } from "./pages/Openings";
import { HipaaAgreementPage } from "./pages/HipaaAgreement";
import { Hipaa } from "./pages/Hipaa";
import { Memberships } from "./pages/Memberships";
import { MembershipPlans } from "./pages/MembershipPlans";
import { MembershipSettings } from "./pages/MembershipSettings";
import { MembershipSignUp } from "./pages/MembershipSignUp";
import { MembershipDetail } from "./pages/MembershipDetail";
import { MemberCards } from "./pages/MemberCards";
import { CheckIn } from "./pages/CheckIn";
import { BookingPage } from "./pages/BookingPage";
import { Fees } from "./pages/Fees";
import { Terms } from "./pages/Terms";
import { Privacy } from "./pages/Privacy";
import { DataDeletion } from "./pages/DataDeletion";
import { SmsTerms } from "./pages/SmsTerms";
import { GiftBuyPage } from "./pages/GiftBuyPage";
import { PayInvoicePage } from "./pages/PayInvoicePage";
import { CardPayPage } from "./pages/CardPayPage";
import { OnlineGiftSettings } from "./pages/OnlineGiftSettings";
import { WorkoutPage } from "./pages/WorkoutPage";
import { Workouts } from "./pages/Workouts";
import { WorkoutExercise } from "./pages/WorkoutExercise";
import { WorkoutSigns } from "./pages/WorkoutSigns";
import { WorkoutPrograms } from "./pages/WorkoutPrograms";
import { WorkoutProgram } from "./pages/WorkoutProgram";
import { WorkoutPerson } from "./pages/WorkoutPerson";
import { PortalPage } from "./pages/PortalPage";
import { BookingSettings } from "./pages/BookingSettings";
import { ForgotPassword, ResetPassword } from "./pages/ForgotPassword";
import { Branding } from "./pages/Branding";
import { Checkout } from "./pages/Checkout";
import { Dashboard } from "./pages/Dashboard";
import { EmailSettings } from "./pages/EmailSettings";
import { Texting } from "./pages/Texting";
import { HandTexts } from "./pages/HandTexts";
import { ClientDetail } from "./pages/ClientDetail";
import { Clients } from "./pages/Clients";
import { GiftCertificate } from "./pages/GiftCertificate";
import { GiftCertificates } from "./pages/GiftCertificates";
import { Import } from "./pages/Import";
import { EarlyList } from "./pages/EarlyList";
import { BringBack } from "./pages/BringBack";
import { Retention } from "./pages/Retention";
import { AutoEmails } from "./pages/AutoEmails";
import { Rewards } from "./pages/Rewards";
import { Modules } from "./pages/Modules";
import { TimeClock } from "./pages/TimeClock";
import { Insurance } from "./pages/Insurance";
import { ClientInsurance } from "./pages/ClientInsurance";
import { Claim } from "./pages/Claim";
import { ProblemReports } from "./pages/ProblemReports";
import { ReportProblem } from "./pages/ReportProblem";
import { OwnerTodos } from "./pages/OwnerTodos";
import { GettingStarted } from "./pages/GettingStarted";
import { More } from "./pages/More";
import { Plan } from "./pages/Plan";
import { PlatformAdmin } from "./pages/PlatformAdmin";
import { InstallApp } from "./pages/InstallApp";
import { Appearance } from "./pages/Appearance";
import { NewAppointment } from "./pages/NewAppointment";
import { Note } from "./pages/Note";
import { TrainingVisit } from "./pages/TrainingVisit";
import { NotesToFinishPage } from "./pages/NotesToFinishPage";
import { PackagesReport } from "./pages/PackagesReport";
import { PaymentSettings } from "./pages/PaymentSettings";
import { SurchargeSettings, SurchargeSign } from "./pages/SurchargeSettings";
import { QuickSale } from "./pages/QuickSale";
import { Receipt } from "./pages/Receipt";
import { Sales } from "./pages/Sales";
import { Schedule } from "./pages/Schedule";
import { Classes } from "./pages/Classes";
import { MemberReports } from "./pages/MemberReports";
import { Software } from "./pages/Software";
import { ClassSetup } from "./pages/ClassSetup";
import { ClassRoster } from "./pages/ClassRoster";
import { ClassBookPage } from "./pages/ClassBookPage";
import { ClassBookingPage } from "./pages/ClassBookingPage";
import { ClassPacks } from "./pages/ClassPacks";
import { ClassPackPage } from "./pages/ClassPackPage";
import { Services } from "./pages/Services";
import { Register } from "./pages/Register";
import { Setup } from "./pages/Setup";
import { SignIn } from "./pages/SignIn";
import { TwoStep } from "./pages/TwoStep";

export function App() {
  const { me, locked, loading } = useSession();
  const location = useLocation();

  // Joining a team by invitation: works signed in or out, no app menus.
  if (location.pathname === "/join") {
    return (
      <Routes>
        <Route path="/join" element={<JoinPage />} />
      </Routes>
    );
  }

  // Joining a membership online (memberships part 2): no sign-in, no app menus.
  if (location.pathname.startsWith("/join/")) {
    return (
      <Routes>
        <Route path="/join/:slug" element={<MembershipJoinPage />} />
      </Routes>
    );
  }

  // A member's own page (the private link is the key, after "#"): no sign-in, no app menus.
  if (location.pathname === "/member") {
    return (
      <Routes>
        <Route path="/member" element={<MemberPage />} />
      </Routes>
    );
  }

  // A new hire's paperwork (HR): no sign-in (the private link is the key), no app menus.
  if (location.pathname === "/hr-packet") {
    return (
      <Routes>
        <Route path="/hr-packet" element={<HrPacketPage />} />
      </Routes>
    );
  }

  // A job offer (HR): no sign-in (the private link is the key), no app menus.
  if (location.pathname === "/offer") {
    return (
      <Routes>
        <Route path="/offer" element={<HrOfferPage />} />
      </Routes>
    );
  }

  // The client's intake forms page: no sign-in (the private link is the key), no app menus.
  if (location.pathname === "/intake") {
    return (
      <Routes>
        <Route path="/intake" element={<IntakePage />} />
      </Routes>
    );
  }

  // The client's page to cancel or change one visit: no sign-in (the private link is the key), no app menus.
  if (location.pathname === "/visit") {
    return (
      <Routes>
        <Route path="/visit" element={<VisitPage />} />
      </Routes>
    );
  }

  // An opening offered to someone on the waitlist: no sign-in (the private link is the key), no app menus.
  if (location.pathname === "/waitlist") {
    return (
      <Routes>
        <Route path="/waitlist" element={<WaitlistOfferPage />} />
      </Routes>
    );
  }

  // A client's estimate (from their email): no sign-in (the private link is the key), no app menus.
  if (location.pathname === "/estimate") {
    return (
      <Routes>
        <Route path="/estimate" element={<ClientEstimatePage />} />
      </Routes>
    );
  }

  // The public business page: no sign-in, no app menus.
  if (location.pathname.startsWith("/p/")) {
    return (
      <Routes>
        <Route path="/p/:slug" element={<PublicBusinessPage />} />
      </Routes>
    );
  }

  // Workouts: the page a machine's QR code opens. Members sign a phone in with an emailed code; no app menus.
  if (location.pathname.startsWith("/workout/")) {
    return (
      <Routes>
        <Route path="/workout/:gym" element={<WorkoutPage />} />
        <Route path="/workout/:gym/progress" element={<WorkoutPage progress />} />
        <Route path="/workout/:gym/videos" element={<WorkoutPage videos />} />
        <Route path="/workout/:gym/:code" element={<WorkoutPage />} />
        <Route path="*" element={<WorkoutPage />} />
      </Routes>
    );
  }

  // The client portal: clients sign in with their own emailed code; no staff sign-in, no app menus.
  if (location.pathname.startsWith("/portal/")) {
    return (
      <Routes>
        <Route path="/portal/:slug" element={<PortalPage />} />
      </Routes>
    );
  }

  // The public gift certificate page: no sign-in, no app menus.
  if (location.pathname.startsWith("/gift/")) {
    return (
      <Routes>
        <Route path="/gift/:slug" element={<GiftBuyPage />} />
      </Routes>
    );
  }

  // The public invoice pay page (from an invoice email): no sign-in, no app menus.
  if (location.pathname.startsWith("/pay/")) {
    return (
      <Routes>
        <Route path="/pay/:token" element={<PayInvoicePage />} />
      </Routes>
    );
  }

  // Paying by card on the client's own phone, from the QR code at checkout: no sign-in, no app menus.
  if (location.pathname.startsWith("/card/")) {
    return (
      <Routes>
        <Route path="/card/:token" element={<CardPayPage />} />
      </Routes>
    );
  }

  // The subscription terms and the fees page: public (linked from Stripe's payment page and emails), no app menus.
  if (location.pathname === "/terms" || location.pathname === "/fees") {
    return (
      <Layout showNav={false}>
        {location.pathname === "/fees" ? <Fees /> : <Terms />}
      </Layout>
    );
  }

  // The privacy policy and texting terms: public (linked from the booking page and the texting number's carrier registration).
  if (location.pathname === "/privacy" || /^\/sms-terms(\/|$)/.test(location.pathname)) {
    return (
      <Layout showNav={false}>
        {location.pathname === "/privacy" ? <Privacy /> : <SmsTerms slug={location.pathname.split("/")[2]} />}
      </Layout>
    );
  }

  // Deleting Facebook and Instagram data: public (Meta's data deletion instructions URL and status page).
  if (location.pathname === "/data-deletion") {
    return (
      <Layout showNav={false}>
        <DataDeletion />
      </Layout>
    );
  }

  // Booking a group class online as a drop-in, and a drop-in's own booking link: no sign-in, no app menus.
  if (location.pathname.startsWith("/book-class/") || location.pathname === "/class-booking" || location.pathname === "/class-pack") {
    return (
      <Routes>
        <Route path="/book-class/:slug" element={<ClassBookPage />} />
        <Route path="/class-booking" element={<ClassBookingPage />} />
        <Route path="/class-pack" element={<ClassPackPage />} />
      </Routes>
    );
  }

  // The public booking page needs no sign-in and has no app menus.
  if (location.pathname.startsWith("/book/")) {
    return (
      <Routes>
        <Route path="/book/:slug" element={<BookingPage />} />
      </Routes>
    );
  }

  if (loading) {
    return (
      <Layout>
        <p role="status">Loading…</p>
      </Layout>
    );
  }

  // The emailed "choose a new password" link: works signed in or out (the reset signs everyone out).
  if (location.pathname === "/reset-password") {
    return (
      <Layout showNav={false}>
        <Routes>
          <Route path="/reset-password" element={<ResetPassword />} />
        </Routes>
      </Layout>
    );
  }

  // Locked (after inactivity, or "Lock"): only the lock screen, no menus or data.
  if (locked) {
    return (
      <Layout showNav={false}>
        <LockScreen firstName={locked.firstName} />
      </Layout>
    );
  }

  if (!me) {
    return (
      <Layout>
        <Routes>
          <Route path="/register" element={<Register />} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="*" element={<SignIn />} />
        </Routes>
      </Layout>
    );
  }

  if (me.businesses.length === 0) {
    return (
      <Layout showNav={false}>
        <Routes>
          <Route path="*" element={<Setup />} />
        </Routes>
      </Layout>
    );
  }

  // A closed business waits to be deleted: only its own screen (reopen, download, close your account).
  const current = currentBusinessSummary(me);
  if (current?.closed) {
    return (
      <Layout showNav={false}>
        <ClosedBusiness business={current} />
      </Layout>
    );
  }

  return (
    <Layout>
      <Routes>
        <Route path="/" element={<Dashboard />} />
        <Route path="/schedule" element={<Schedule />} />
        <Route path="/schedule/new" element={<NewAppointment />} />
        <Route path="/schedule/text-reminders" element={<HandTexts />} />
        <Route path="/clients" element={<Clients />} />
        <Route path="/clients/:clientId" element={<ClientDetail />} />
        <Route path="/notes/to-finish" element={<NotesToFinishPage />} />
        <Route path="/notes/:noteId" element={<Note />} />
        <Route path="/training-visits/:visitId" element={<TrainingVisit />} />
        <Route path="/services" element={<Services />} />
        <Route path="/availability" element={<Availability />} />
        <Route path="/calendar-sync" element={<CalendarSync />} />
        <Route path="/rooms" element={<Rooms />} />
        <Route path="/levels" element={<Levels />} />
        <Route path="/beauty" element={<Beauty />} />
        <Route path="/lessons" element={<Lessons />} />
        <Route path="/lessons/students/:clientId" element={<StudentLessonsPage />} />
        <Route path="/lessons/:appointmentId/:date" element={<LessonVisit />} />
        <Route path="/hr" element={<Hr />} />
        <Route path="/hr/new" element={<HrNew />} />
        <Route path="/hr/documents" element={<HrDocuments />} />
        <Route path="/hr/offers/new" element={<HrOfferEdit />} />
        <Route path="/hr/offers/:offerId" element={<HrOffer />} />
        <Route path="/hr/offers/:offerId/edit" element={<HrOfferEdit key="edit" />} />
        <Route path="/hr/packets/:packetId" element={<HrPacket />} />
        <Route path="/payroll" element={<Payroll />} />
        <Route path="/payroll/tax-tables" element={<TaxTables />} />
        <Route path="/payroll/people/new" element={<PayrollPerson />} />
        <Route path="/payroll/people/:personId" element={<PayrollPerson />} />
        <Route path="/payroll/runs/:runId" element={<PayRun />} />
        <Route path="/payroll/runs/:runId/stub/:personId" element={<PayStub />} />
        <Route path="/import" element={<Import />} />
        <Route path="/early-list" element={<EarlyList />} />
        <Route path="/retention" element={<Retention />} />
        <Route path="/bring-back" element={<BringBack />} />
        <Route path="/checkout" element={<Checkout />} />
        <Route path="/sales" element={<Sales />} />
        <Route path="/quick-sale" element={<QuickSale />} />
        <Route path="/sales/:saleId" element={<Receipt />} />
        <Route path="/payments" element={<PaymentSettings />} />
        <Route path="/packages" element={<PackagesReport />} />
        <Route path="/gift-certificates" element={<GiftCertificates />} />
        <Route path="/online-gifts" element={<OnlineGiftSettings />} />
        <Route path="/surcharge" element={<SurchargeSettings />} />
        <Route path="/surcharge/sign" element={<SurchargeSign />} />
        <Route path="/gift-certificates/:giftId" element={<GiftCertificate />} />
        <Route path="/email" element={<EmailSettings />} />
        <Route path="/texting" element={<Texting />} />
        <Route path="/online-booking" element={<BookingSettings />} />
        <Route path="/accounting" element={<Accounting />} />
        <Route path="/accounting/expenses" element={<Expenses />} />
        <Route path="/invoices" element={<Invoices />} />
        <Route path="/marketing" element={<Marketing />} />
        <Route path="/marketing/designs" element={<Designs />} />
        <Route path="/marketing/campaigns" element={<Campaigns />} />
        <Route path="/marketing/automatic" element={<AutoEmails />} />
        <Route path="/marketing/rewards" element={<Rewards />} />
        <Route path="/marketing/page" element={<BusinessPageSettings />} />
        <Route path="/marketing/planner" element={<Planner />} />
        <Route path="/marketing/social" element={<Social />} />
        <Route path="/marketing/social/return" element={<SocialReturn />} />
        <Route path="/marketing/ads" element={<Ads />} />
        <Route path="/marketing/ads/new" element={<AdEditor />} />
        <Route path="/marketing/ads/:adId" element={<AdEditor />} />
        <Route path="/marketing/campaigns/new" element={<CampaignEditor />} />
        <Route path="/marketing/campaigns/:campaignId" element={<CampaignEditor />} />
        <Route path="/marketing/designs/new" element={<DesignEditor />} />
        <Route path="/marketing/designs/:designId" element={<DesignEditor />} />
        <Route path="/estimates" element={<Estimates />} />
        <Route path="/estimates/new" element={<EstimateEdit />} />
        <Route path="/estimates/:estimateId" element={<EstimateView />} />
        <Route path="/estimates/:estimateId/edit" element={<EstimateEdit key="edit" />} />
        <Route path="/invoices/new" element={<InvoiceEdit />} />
        <Route path="/invoices/unpaid" element={<InvoiceAging />} />
        <Route path="/invoices/:invoiceId" element={<InvoiceView />} />
        <Route path="/invoices/:invoiceId/edit" element={<InvoiceEdit key="edit" />} />
        <Route path="/accounting/mileage" element={<Mileage />} />
        <Route path="/accounting/books" element={<Books />} />
        <Route path="/accounting/books/:view" element={<Books />} />
        <Route path="/accounting/books/bank/report/:rid" element={<BankReport />} />
        <Route path="/bank-connect" element={<BankConnect />} />
        <Route path="/accounting/reports/:reportId" element={<Report />} />
        <Route path="/intake-forms/:formId" element={<IntakeFormView />} />
        <Route path="/intake-settings" element={<IntakeSettingsPage />} />
        <Route path="/statement-settings" element={<StatementSettings />} />
        <Route path="/team" element={<Team />} />
        <Route path="/agreement" element={<AgreementPage />} />
        <Route path="/more" element={<More />} />
        <Route path="/plan" element={<Plan />} />
        <Route path="/admin" element={<PlatformAdmin />} />
        <Route path="/install" element={<InstallApp />} />
        <Route path="/appearance" element={<Appearance />} />
        <Route path="/schedule/waitlist" element={<Waitlist />} />
        <Route path="/openings" element={<Openings />} />
        <Route path="/hipaa" element={<Hipaa />} />
        <Route path="/hipaa-agreement" element={<HipaaAgreementPage />} />
        <Route path="/classes" element={<Classes />} />
        <Route path="/member-reports" element={<MemberReports />} />
        <Route path="/software" element={<Software />} />
        <Route path="/classes/setup" element={<ClassSetup />} />
        <Route path="/classes/packs" element={<ClassPacks />} />
        <Route path="/classes/:classId/:date" element={<ClassRoster />} />
        <Route path="/memberships" element={<Memberships />} />
        <Route path="/memberships/join-link" element={<MembershipJoinLink />} />
        <Route path="/memberships/plans" element={<MembershipPlans />} />
        <Route path="/memberships/settings" element={<MembershipSettings />} />
        <Route path="/memberships/new" element={<MembershipSignUp />} />
        <Route path="/memberships/:accountId" element={<MembershipDetail />} />
        <Route path="/memberships/:accountId/cards" element={<MemberCards />} />
        <Route path="/check-in" element={<CheckIn />} />
        <Route path="/workouts" element={<Workouts />} />
        <Route path="/workouts/exercises/:exerciseId" element={<WorkoutExercise />} />
        <Route path="/workouts/signs" element={<WorkoutSigns />} />
        <Route path="/workouts/programs" element={<WorkoutPrograms />} />
        <Route path="/workouts/programs/:programId" element={<WorkoutProgram />} />
        <Route path="/workouts/people/:clientId" element={<WorkoutPerson />} />
        <Route path="/modules" element={<Modules />} />
        <Route path="/your-to-do" element={<OwnerTodos />} />
        <Route path="/time-clock" element={<TimeClock />} />
        <Route path="/insurance" element={<Insurance />} />
        <Route path="/insurance/claims/:claimId" element={<Claim />} />
        <Route path="/clients/:clientId/insurance" element={<ClientInsurance />} />
        <Route path="/problem-reports" element={<ProblemReports />} />
        <Route path="/report-problem" element={<ReportProblem />} />
        <Route path="/getting-started" element={<GettingStarted />} />
        <Route path="/activity" element={<Activity />} />
        <Route path="/your-data" element={<YourData />} />
        <Route path="/emergency-access" element={<EmergencyAccess />} />
        <Route path="/account" element={<Account />} />
        <Route path="/branding" element={<Branding />} />
        <Route path="/account/two-step" element={<TwoStep />} />
        <Route path="/setup" element={<Setup />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Layout>
  );
}
