// Values the seed data and the GraphQL filter understand.
export const SKILLS = ["Python", "TypeScript", "React", "Node.js", "SQL", "GraphQL", "AWS", "Docker", "Kubernetes", "Java", "Spark", "PyTorch", "LLMs", "RAG", "PostgreSQL", "Kafka"] as const;
export const CITIES = ["New York", "San Francisco", "Seattle", "Austin", "Boston", "Chicago"] as const;
export const TITLES = ["Software Engineer", "Data Engineer", "ML Engineer", "Backend Engineer", "Full Stack Engineer", "Data Scientist", "AI Engineer"] as const;

export type JobFilter = {
  titleContains?: string | null;
  location?: string | null;
  remote?: boolean | null;
  minSalary?: number | null;
  skill?: string | null;
};
