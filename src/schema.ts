export const typeDefs = /* GraphQL */ `
  scalar File

  enum Role { CANDIDATE EMPLOYER }
  enum Level { INTERN ENTRY MID SENIOR MANAGER }
  enum Category { ENGINEERING DATA_AI PRODUCT DESIGN SALES_MARKETING OPERATIONS OTHER }
  enum ApplicationStatus { APPLIED INTERVIEW OFFER REJECTED }
  "EASY_APPLY: applied in JobGraph to a job an employer posted here. TRACKED: applied on the company's own site and tracked here."
  enum ApplicationKind { EASY_APPLY TRACKED }
  enum JobSort { NEWEST RELEVANCE BEST_MATCH }

  type JobFit {
    """Share of open jobs this one ranks above for the resume (0 to 99)."""
    percentile: Int!
    """In the top N percent of open jobs for the resume."""
    top: Int!
    label: String!
    """The resume passage closest to this job."""
    reason: String
  }
  enum JobStatus { OPEN CLOSED }

  type User {
    id: ID!
    name: String!
    email: String!
    role: Role!
    headline: String!
    location: String!
    skills: [String!]!
    "The employer's company. Null for job seekers."
    company: Company
    resume: Resume
    applications(status: ApplicationStatus): [Application!]!
    savedJobs: [Job!]!
    "Searches you asked to be alerted about. Only visible to you."
    savedSearches: [SavedSearch!]!
    unreadNotifications: Int!
    "Facts the eligibility check uses. Only visible to the user themselves."
    workAuthorization: WorkAuthorization
    "Graduation month, YYYY-MM."
    graduation: String
    yearsExperience: Int
    hasClearance: Boolean!
  }

  enum WorkAuthorization {
    US_CITIZEN
    PERMANENT_RESIDENT
    "Allowed to work without sponsorship, now and later (for example an EAD)."
    AUTHORIZED
    "F-1 student: can work on CPT or OPT, will need an H-1B later."
    STUDENT_VISA
    NEEDS_SPONSORSHIP
  }

  "A knockout rule read from the posting, with the sentence it came from."
  type Requirement { kind: String!, label: String!, quote: String! }

  enum FreshnessLevel { NEW ACTIVE LONG_OPEN STALE EVERGREEN }
  type Freshness {
    level: FreshnessLevel!
    label: String!
    detail: String!
    daysOpen: Int!
    "When JobGraph last saw the job on the company's own careers site. Jobs that disappear are closed within a day."
    lastCheckedAt: String
    "Times this role was taken down and posted again, as far as JobGraph has seen."
    reposts: Int!
    "The sentence that says the posting is a talent pool, if any."
    quote: String
  }

  enum CheckOutcome { PASS WARN FAIL UNKNOWN }
  type EligibilityCheck { kind: String!, outcome: CheckOutcome!, message: String!, quote: String! }

  enum Verdict {
    "Nothing in the posting rules the candidate out."
    ELIGIBLE
    "Something is worth checking, such as a soft no-sponsorship line or a small experience gap."
    CHECK
    "A rule in the posting rules the candidate out."
    NOT_ELIGIBLE
    "The posting has rules the candidate's profile can't answer yet."
    NEEDS_PROFILE
  }
  type Eligibility { verdict: Verdict!, summary: String!, checks: [EligibilityCheck!]! }

  type Resume {
    filename: String!
    updatedAt: String!
    "Skills found in the resume text."
    skills: [String!]!
    "Path to download the file with the same Bearer token: GET <api>/files/resume/<userId>."
    downloadPath: String!
  }

  type Company {
    id: ID!
    name: String!
    slug: String!
    website: String
    about: String!
    "greenhouse or lever for imported boards, employer for companies that post here."
    source: String!
    openJobs: Int!
    jobs(first: Int = 10, after: String): JobConnection!
    "H-1B labor applications this company filed, from public Department of Labor data."
    sponsorship: Sponsorship!
  }

  "From certified H-1B Labor Condition Applications, the first step of an H-1B petition."
  type Sponsorship {
    fiscalYear: Int!
    filings: Int!
    "Filings at prevailing wage level I, the entry level."
    entryLevel: Int!
    topTitles: [String!]!
    "The legal names the filings were made under."
    employerNames: [String!]!
    families: [FamilySponsorship!]!
  }
  type FamilySponsorship { category: Category!, filings: Int!, entryLevel: Int!, medianWage: Int }
  type JobSponsorship {
    fiscalYear: Int!
    filings: Int!
    entryLevel: Int!
    employerNames: [String!]!
    "Filings for roles in the same job family as this job."
    similar: FamilySponsorship!
    summary: String!
  }

  type Job {
    id: ID!
    title: String!
    company: Company!
    location: String!
    remote: Boolean!
    level: Level!
    category: Category!
    department: String!
    employmentType: String!
    salaryMin: Int
    salaryMax: Int
    postedAt: String!
    source: String!
    status: JobStatus!
    "True when you apply inside JobGraph; false when you apply on the company's site (applyUrl)."
    easyApply: Boolean!
    applyUrl: String
    "Sanitized HTML."
    description: String!
    snippet: String!
    skills: [String!]!
    applicationCount: Int!
    saved: Boolean!
    "The signed-in user's application to this job, if any."
    myApplication: Application
    "Share of the job's skills found in your profile and resume (0 to 1). Null when signed out."
    matchScore: Float
    """How the signed-in job seeker's resume fits this job, compared with all open jobs. Null without a resume."""
    fit: JobFit
    missingSkills: [String!]!
    "Sponsorship, citizenship, clearance, graduation, enrollment and experience rules found in the posting."
    requirements: [Requirement!]!
    "Is this job real and current? Based on how long it has been up, talent-pool wording and reposts."
    freshness: Freshness!
    "The company's H-1B record for this kind of role."
    sponsorship: JobSponsorship!
    "Whether the signed-in job seeker can get this job, checked against their profile. Null when signed out."
    eligibility: Eligibility
  }

  type Candidate {
    id: ID!
    name: String!
    email: String!
    headline: String!
    location: String!
    skills: [String!]!
    hasResume: Boolean!
    resumeText: String
  }

  type Application {
    id: ID!
    status: ApplicationStatus!
    kind: ApplicationKind!
    notes: String!
    appliedAt: String!
    updatedAt: String!
    job: Job!
    "Visible to the candidate and to the employer that owns the job."
    candidate: Candidate!
  }

  "A plain-English search saved for alerts. New matching jobs arrive as notifications after each daily import."
  type SavedSearch {
    id: ID!
    query: String!
    "Only alert about jobs whose posting rules don't rule you out."
    eligibleOnly: Boolean!
    createdAt: String!
    lastCheckedAt: String!
    "Open jobs that match it now."
    matches: Int!
    "Matching jobs JobGraph first saw in the last 7 days."
    newThisWeek: Int!
  }

  type Notification {
    id: ID!
    kind: String!
    message: String!
    createdAt: String!
    read: Boolean!
    job: Job
    application: Application
  }

  type PageInfo { endCursor: String, hasNextPage: Boolean! }
  type JobEdge { cursor: String!, node: Job! }
  type JobConnection { edges: [JobEdge!]!, pageInfo: PageInfo!, totalCount: Int! }
  type StatusCount { status: ApplicationStatus!, count: Int! }
  type Stats {
    openJobs: Int!
    companies: Int!
    lastImportAt: String
    """Open jobs ready for resume matching."""
    matchableJobs: Int!
  }

  input JobFilter {
    "Full-text search over title, team and description."
    keywords: String
    titleContains: String
    location: String
    remote: Boolean
    minSalary: Int
    skill: String
    levels: [Level!]
    categories: [Category!]
    "Company slug."
    company: String
    easyApplyOnly: Boolean
    postedWithinDays: Int
    "Hide jobs whose posting rules the signed-in job seeker out (sponsorship, citizenship, clearance, graduation date, experience)."
    eligibleOnly: Boolean
    "Hide talent pools and jobs that have been up for more than 6 months."
    hideStale: Boolean
    "Only companies that filed at least 5 H-1B applications for this job's family last fiscal year."
    sponsorsH1b: Boolean
  }

  type ParsedFilter {
    keywords: String
    titleContains: String
    location: String
    remote: Boolean
    minSalary: Int
    skill: String
    levels: [Level!]
    "The company named in the search, if JobGraph has its jobs."
    company: Company
  }

  "A company that posts jobs only on its own careers site, with a link to search there."
  type ElsewhereLink { name: String!, url: String! }

  type SearchResult {
    parser: String!
    filter: ParsedFilter!
    jobs: JobConnection!
    "Set when the search names a company whose jobs are only on its own site (for example Google)."
    elsewhere: ElsewhereLink
    "Words in the search that may name a company JobGraph hasn't imported yet. Call lookupCompany to fetch its jobs."
    lookupName: String
  }

  enum LookupStatus { FOUND, NOT_FOUND }

  "The result of looking a company up on the public job feeds."
  type CompanyLookup {
    status: LookupStatus!
    company: Company
    "Jobs imported for it (technical roles only)."
    jobs: Int!
  }

  type AuthPayload {
    token: String!
    user: User!
    "True when this sign-in just created the account (so the app can open the profile setup)."
    newAccount: Boolean!
  }
  "What the sign-in page needs to know. googleClientId is null when Google sign-in isn't set up."
  type AuthConfig { googleClientId: String }

  input SignUpInput {
    name: String!
    email: String!
    password: String!
    role: Role!
    "Required for employers: the company you hire for."
    companyName: String
  }

  input ProfileInput {
    name: String, headline: String, location: String, skills: [String!]
    workAuthorization: WorkAuthorization, graduation: String, yearsExperience: Int, hasClearance: Boolean
  }

  input JobInput {
    title: String!
    location: String!
    remote: Boolean!
    level: Level!
    employmentType: String = "Full-time"
    department: String = ""
    salaryMin: Int
    salaryMax: Int
    "Plain text. Lines starting with - become bullet points."
    description: String!
  }

  type Query {
    me: User
    job(id: ID!): Job
    jobs(filter: JobFilter, sort: JobSort = NEWEST, first: Int = 20, after: String): JobConnection!
    "Plain-English search, such as 'remote python jobs over 150k' or 'new grad data engineer in New York'."
    searchJobs(query: String!, filter: JobFilter, sort: JobSort, first: Int = 20, after: String): SearchResult!
    companies: [Company!]!
    company(slug: String!): Company
    pipeline: [StatusCount!]!
    notifications(first: Int = 20): [Notification!]!
    stats: Stats!
    authConfig: AuthConfig!
    "Employer: every job your company posted, open or closed."
    myJobs: [Job!]!
    "Employer: applicants to one of your jobs."
    applicants(jobId: ID!, status: ApplicationStatus): [Application!]!
  }

  type Mutation {
    "Finds the company a search names on the public job feeds (Greenhouse, Lever, Ashby, SmartRecruiters, Workday, amazon.jobs) and imports its jobs."
    lookupCompany(query: String!): CompanyLookup!
    signUp(input: SignUpInput!): AuthPayload!
    login(email: String!, password: String!): AuthPayload!
    "Signs in (or signs up as a job seeker) with the ID token from Google's Sign in with Google button."
    googleSignIn(credential: String!): AuthPayload!
    updateProfile(input: ProfileInput!): User!
    "PDF or plain text, up to 2 MB."
    uploadResume(file: File!): User!
    deleteResume: User!
    saveJob(jobId: ID!): Job!
    unsaveJob(jobId: ID!): Job!
    "Easy Apply to a job posted on JobGraph. Sends your profile and resume to the employer."
    applyToJob(jobId: ID!, notes: String): Application!
    "Track a job you applied to on the company's own site."
    trackApplication(jobId: ID!, notes: String): Application!
    updateApplicationStatus(id: ID!, status: ApplicationStatus!): Application!
    withdrawApplication(id: ID!): Boolean!
    postJob(input: JobInput!): Job!
    closeJob(id: ID!): Job!
    "Save a search and get a notification when new jobs match it (up to 10 searches)."
    saveSearch(query: String!, eligibleOnly: Boolean = false): SavedSearch!
    deleteSavedSearch(id: ID!): Boolean!
    markNotificationsRead: Int!
  }

  type Subscription {
    applicationUpdated: Application!
    notificationAdded: Notification!
  }
`;
