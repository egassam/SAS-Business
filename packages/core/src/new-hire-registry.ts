/**
 * Where each state takes new-hire reports, and how many days it gives.
 *
 * Sources (checked 2026-12-18): the federal Office of Child Support Services'
 * "State Contact and Program Information, State New Hire Reporting" (updated by
 * each state 2025 to 2026) for the deadlines and most addresses; where that list
 * cuts an address short, the American Payroll Association's "Directory of State
 * New Hire Reporting Agencies" (rev. 2-5-24) or the state's own site.
 * Federal law gives 20 days; the states below that ask sooner say so.
 * A state can move its site: if a link stops working, update it here.
 */
export interface NewHireRegistry {
  /** The state's new-hire reporting website. */
  url: string;
  /** Days after the start date the report is due. */
  days: number;
}

const r = (url: string, days = 20): NewHireRegistry => ({ url, days });

export const NEW_HIRE_REGISTRIES: Readonly<Record<string, NewHireRegistry>> = {
  AL: r("https://labor.alabama.gov/nh/new-hire.aspx", 7),
  AK: r("https://acsess.childsupport.alaska.gov/businessportal/_/"),
  AZ: r("https://newhire-reporting.com/AZ-Newhire/Default.aspx"),
  AR: r("https://www.workforce.arkansas.gov/Tax21/Home.aspx"),
  CA: r("https://www.edd.ca.gov/Payroll_Taxes/New_Hire_Reporting.htm"),
  CO: r("https://www.newhire.state.co.us"),
  CT: r("https://ct.gov/ReportNewHires"),
  DE: r("https://www.de-newhire.com/de-Newhire/default.aspx"),
  DC: r("https://dc-newhire.com/"),
  FL: r("https://servicesforemployers.floridarevenue.com/Pages/home.aspx"),
  GA: r("https://ga-newhire.com/", 10),
  HI: r("https://ag.hawaii.gov/csea/employer-information/"),
  ID: r("https://www.labor.idaho.gov/dnn/Businesses/Report-New-Hires"),
  IL: r("https://newhire.hfs.illinois.gov/NewHireWeb/NewHireReporting.jsp"),
  IN: r("https://www.in-newhire.com"),
  IA: r("https://secureapp.dhs.state.ia.us/epay/", 15),
  KS: r("https://www.dol.ks.gov/employers/employer-services/new-hire-reporting"),
  KY: r("https://ky-newhire.com"),
  LA: r("https://dcfs.louisiana.gov/child-support-enforcement/new-hire-registry/"),
  ME: r("https://portal.maine.gov/newhire/", 7),
  MD: r("https://mdnewhire.com"),
  MA: r("https://www.mass.gov/info-details/learn-about-the-new-hire-reporting-program", 14),
  MI: r("https://www.mi-newhire.com/"),
  MN: r("https://mn-newhire.com/"),
  MS: r("https://ms-newhire.com", 15),
  MO: r("https://www.missouriemployer.dss.mo.gov/NewHireInfo.aspx"),
  MT: r("https://dphhs.mt.gov/cssd/employerinfo/newhirereporting"),
  NE: r("https://ne-newhire.com/"),
  NV: r("http://ui.nv.gov/ess.html"),
  NH: r("https://www.nhes.nh.gov/services/employers/compliance.htm"),
  NJ: r("https://www.njcsesp.com/"),
  NM: r("https://nm-newhire.com/"),
  NY: r("https://www.tax.ny.gov/bus/wt/newhire.htm"),
  NC: r("https://ncnewhires.ncdhhs.gov/"),
  ND: r("https://childsupport.dhs.nd.gov/employers/new-hire-reporting"),
  OH: r("https://oh-newhire.com"),
  OK: r("https://www.ok.gov/oesc/newhire/app/index.php"),
  OR: r("https://www.doj.state.or.us/child-support/for-employers/report-new-hires/"),
  PA: r("https://www.pacareerlink.pa.gov/jponline//Common/LandingPage/ReportNewHires"),
  RI: r("https://ri-newhire.com", 14),
  SC: r("https://newhire.sc.gov/"),
  SD: r("https://dlr.sd.gov/ra/new_hire_reporting/default.aspx"),
  TN: r("https://tnnewhire.com/"),
  TX: r("https://employer.oag.texas.gov/employerportal/s/"),
  UT: r("https://jobs.utah.gov/ui/employer/employerhome.aspx"),
  VT: r("https://labor.vermont.gov/unemployment-insurance/unemployment-information-employers/employer-online-services/new-hire", 10),
  VA: r("https://va-newhire.com/"),
  WA: r("https://www.newhire.wa.gov"),
  WV: r("https://www.wv-newhire.com/", 14),
  WI: r("https://www.wi-newhire.com"),
  WY: r("https://newhire-reporting.com/WY-Newhire/default.aspx"),
};

export const newHireRegistry = (state: string): NewHireRegistry | null => NEW_HIRE_REGISTRIES[state] ?? null;
