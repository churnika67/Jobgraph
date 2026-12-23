export const typeDefs = /* GraphQL */ `
  enum ApplicationStatus { APPLIED INTERVIEW OFFER REJECTED }

  type User {
    id: ID!
    name: String!
    email: String!
    skills: [String!]!
    applications(status: ApplicationStatus): [Application!]!
  }

  type Company {
    id: ID!
    name: String!
    industry: String!
    hqCity: String!
    jobs(first: Int = 10, after: String): JobConnection!
  }

  type Job {
    id: ID!
    title: String!
    location: String!
    remote: Boolean!
    salaryMin: Int!
    salaryMax: Int!
    postedAt: String!
    company: Company!
    skills: [String!]!
    applicationCount: Int!
    "Share of this job's skills the signed-in user has, from 0 to 1. Null when signed out."
    matchScore: Float
    "The signed-in user's application status for this job, or null if they have not applied."
    myStatus: ApplicationStatus
  }

  type Application {
    id: ID!
    status: ApplicationStatus!
    notes: String!
    appliedAt: String!
    job: Job!
  }

  type PageInfo { endCursor: String, hasNextPage: Boolean! }
  type JobEdge { cursor: String!, node: Job! }
  type JobConnection { edges: [JobEdge!]!, pageInfo: PageInfo!, totalCount: Int! }

  type StatusCount { status: ApplicationStatus!, count: Int! }

  input JobFilter {
    titleContains: String
    location: String
    remote: Boolean
    minSalary: Int
    skill: String
  }

  type AuthPayload { token: String!, user: User! }

  "The filter a plain-English search was turned into."
  type ParsedFilter {
    titleContains: String
    location: String
    remote: Boolean
    minSalary: Int
    skill: String
  }

  type SearchResult {
    "llm, rules, or rules-fallback (the LLM parser was on but failed)."
    parser: String!
    filter: ParsedFilter!
    jobs: JobConnection!
  }

  type Query {
    me: User
    job(id: ID!): Job
    jobs(filter: JobFilter, first: Int = 10, after: String): JobConnection!
    companies: [Company!]!
    "Counts of the signed-in user's applications by status."
    pipeline: [StatusCount!]!
    "Search in plain English, e.g. remote python jobs in NYC over 150k."
    searchJobs(query: String!, first: Int = 10, after: String): SearchResult!
  }

  type Mutation {
    login(email: String!, password: String!): AuthPayload!
    applyToJob(jobId: ID!, notes: String): Application!
    updateApplicationStatus(id: ID!, status: ApplicationStatus!): Application!
    withdrawApplication(id: ID!): Boolean!
  }

  type Subscription {
    "Pushes the signed-in user's applications when they are created or change status."
    applicationUpdated: Application!
  }
`;
