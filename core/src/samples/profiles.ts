import { ProfileSchema, type Profile } from "../profile";

/** Fictional people for the demo and tests. Names, companies and contact details are made up. */
const raw = {
  "fullstack-engineer": {
    name: "Maya Chen",
    headline: "Full-stack engineer with 7 years building B2B SaaS products",
    summary:
      "Ships product end to end in TypeScript, React and Node.js, with a strong Postgres background. Likes small teams and owning features from design review to on-call.",
    contact: { email: "maya.chen@example.com", location: "Denver, CO", github: "https://github.com/example-maya" },
    targetRoles: ["Full-Stack Engineer", "Senior Software Engineer", "Backend Engineer", "Product Engineer"],
    seniority: ["senior"],
    employmentTypes: ["full_time"],
    locations: { preferred: ["Denver, CO"], remote: "preferred" },
    salaryFloor: { annualUsd: 150000 },
    skills: ["TypeScript", "JavaScript", "React", "Next.js", "Node.js", "PostgreSQL", "GraphQL", "REST APIs", "AWS", "Docker", "CI/CD", "Testing"],
    experience: [
      {
        company: "Ledgerline",
        title: "Senior Software Engineer",
        start: "2022-02",
        end: null,
        location: "Remote",
        highlights: [
          "Led a team of 3 engineers rebuilding the invoicing product in React and Node.js, cutting page load time by 60%",
          "Designed the PostgreSQL schema and migrations for multi-currency billing serving 4,000 business customers",
          "Built a GraphQL API gateway on AWS Lambda with end-to-end tests in CI, reducing production incidents by 40%",
          "Partnered with designers and talked to users every sprint to shape new product features",
          "Mentored two junior engineers through code review and pairing",
        ],
        skills: ["TypeScript", "React", "Node.js", "PostgreSQL", "GraphQL", "AWS"],
      },
      {
        company: "Trailhead Health",
        title: "Software Engineer",
        start: "2019-06",
        end: "2022-01",
        location: "Denver, CO",
        highlights: [
          "Shipped patient scheduling features in a Next.js and REST API stack used by 120 clinics",
          "Introduced Docker-based local environments and a GitHub Actions CI/CD pipeline",
          "Wrote integration tests that raised coverage from 35% to 80%",
        ],
        skills: ["JavaScript", "Next.js", "REST APIs", "Docker", "CI/CD"],
      },
      {
        company: "Pixel Foundry",
        title: "Junior Web Developer",
        start: "2017-08",
        end: "2019-05",
        highlights: ["Built responsive marketing sites and an internal CMS in JavaScript and PHP"],
        skills: ["JavaScript", "HTML", "CSS"],
      },
    ],
    education: [{ school: "Colorado State University", degree: "B.S. Computer Science", year: 2017 }],
    avoid: ["security clearance"],
  },
  "product-designer": {
    name: "Jordan Rivera",
    headline: "Product designer with 6 years designing web and mobile products",
    summary:
      "End-to-end product designer: research, interaction design, prototyping and design systems. Works closely with engineers and cares about accessibility.",
    contact: { email: "jordan.rivera@example.com", location: "Brooklyn, NY", website: "https://example.com/jordan-portfolio" },
    targetRoles: ["Product Designer", "Senior Product Designer", "UX Designer"],
    seniority: ["senior"],
    employmentTypes: ["full_time"],
    locations: { preferred: ["New York, NY"], remote: "open" },
    salaryFloor: { annualUsd: 130000 },
    skills: ["Figma", "Prototyping", "User Research", "Usability Testing", "Design Systems", "Interaction Design", "Accessibility", "Wireframing", "Mobile Design", "UX Writing"],
    experience: [
      {
        company: "Brightcart",
        title: "Senior Product Designer",
        start: "2022-09",
        end: null,
        location: "New York, NY",
        highlights: [
          "Redesigned the checkout flow in Figma based on usability testing with 30 shoppers, lifting conversion by 12%",
          "Built and maintain the company design system: 80 components with accessibility (WCAG AA) guidance",
          "Ran weekly user research sessions and turned findings into a prioritized roadmap with product managers",
        ],
        skills: ["Figma", "Design Systems", "Usability Testing", "Accessibility"],
      },
      {
        company: "Waypoint Travel",
        title: "Product Designer",
        start: "2020-06",
        end: "2022-08",
        location: "New York, NY",
        highlights: [
          "Designed the iOS and Android booking app from wireframes to high-fidelity prototypes",
          "Partnered with engineers to ship 25+ features, writing interaction specs and UX copy",
          "Introduced a research repository that the whole product team used for planning",
        ],
        skills: ["Mobile Design", "Prototyping", "Wireframing", "UX Writing"],
      },
    ],
    education: [{ school: "Parsons School of Design", degree: "BFA Communication Design", year: 2020 }],
    avoid: [],
  },
  "freelance-contractor": {
    name: "Alex Morgan",
    headline: "Freelance data and analytics engineer, 9 years in SQL, dbt and BI",
    summary:
      "Independent contractor who sets up data warehouses, dbt models and dashboards for startups and mid-size companies. Remote only, contract work.",
    contact: { email: "alex.morgan@example.com", location: "Portland, OR" },
    targetRoles: ["Analytics Engineer", "Data Engineer", "Data Analyst", "BI Developer"],
    seniority: ["senior"],
    employmentTypes: ["contract"],
    locations: { preferred: [], remote: "only" },
    salaryFloor: { hourlyUsd: 90 },
    skills: ["SQL", "dbt", "Python", "Snowflake", "BigQuery", "Looker", "Tableau", "Airflow", "Data Modeling", "ETL"],
    experience: [
      {
        company: "Morgan Data Consulting",
        title: "Independent Analytics Engineer",
        start: "2020-03",
        end: null,
        location: "Remote",
        highlights: [
          "Built Snowflake warehouses and dbt projects for 11 startup clients, replacing spreadsheet reporting",
          "Designed data models and Looker dashboards used weekly by executive teams",
          "Migrated a client's nightly ETL from cron scripts to Airflow, cutting failures from weekly to rare",
          "Wrote Python pipelines that load Stripe, HubSpot and product events into BigQuery",
        ],
        skills: ["Snowflake", "dbt", "Looker", "Airflow", "Python", "BigQuery"],
      },
      {
        company: "Northwind Retail",
        title: "Senior Data Analyst",
        start: "2016-01",
        end: "2020-02",
        location: "Portland, OR",
        highlights: [
          "Owned SQL reporting and Tableau dashboards for a 200-store retail chain",
          "Built demand forecasting models in Python that reduced overstock by 8%",
        ],
        skills: ["SQL", "Tableau", "Python"],
      },
      {
        company: "Clearwater Bank",
        title: "Data Analyst",
        start: "2014-06",
        end: "2015-12",
        highlights: ["Automated monthly risk reports with SQL and Excel"],
        skills: ["SQL"],
      },
    ],
    education: [{ school: "University of Oregon", degree: "B.S. Economics", year: 2014 }],
    avoid: ["on-site"],
  },
} as const;

export const SAMPLE_PROFILE_IDS = ["fullstack-engineer", "product-designer", "freelance-contractor"] as const;
export type SampleProfileId = (typeof SAMPLE_PROFILE_IDS)[number];

export const SAMPLE_PROFILES: Record<SampleProfileId, Profile> = Object.fromEntries(
  Object.entries(raw).map(([id, p]) => [id, ProfileSchema.parse(p)]),
) as Record<SampleProfileId, Profile>;

export const SAMPLE_PROFILE_LABELS: Record<SampleProfileId, string> = {
  "fullstack-engineer": "Full-stack engineer",
  "product-designer": "Product designer",
  "freelance-contractor": "Freelance contractor",
};

export function isSampleProfileId(id: string): id is SampleProfileId {
  return (SAMPLE_PROFILE_IDS as readonly string[]).includes(id);
}
