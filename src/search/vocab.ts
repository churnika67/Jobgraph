// Values the plain-English parser recognises.
export const SKILLS = ["Python", "TypeScript", "React", "Node.js", "SQL", "GraphQL", "AWS", "Docker", "Kubernetes", "Java", "Spark", "PyTorch", "LLMs", "RAG", "PostgreSQL", "Kafka"] as const;
export const CITIES = ["New York", "San Francisco", "Seattle", "Austin", "Boston", "Chicago"] as const;
export const TITLES = ["Software Engineer", "Data Engineer", "ML Engineer", "Backend Engineer", "Full Stack Engineer", "Data Scientist", "AI Engineer"] as const;

export type Level = "INTERN" | "ENTRY" | "MID" | "SENIOR" | "MANAGER";

export type JobFilter = {
  keywords?: string | null;
  titleContains?: string | null;
  location?: string | null;
  remote?: boolean | null;
  minSalary?: number | null;
  skill?: string | null;
  levels?: Level[] | null;
  categories?: string[] | null;
  company?: string | null;
  easyApplyOnly?: boolean | null;
  postedWithinDays?: number | null;
};
