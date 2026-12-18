import { JobPostingSchema, type JobPosting } from "../jobs/types";

/**
 * Fifteen fictional postings for the demo, tests and evals. Companies and people are made up;
 * any resemblance to a real company is accidental.
 */
type Seed = Omit<JobPosting, "source" | "url" | "postedAt"> & { postedAt: string };

const seeds: Seed[] = [
  {
    id: "j01",
    title: "Senior Full-Stack Engineer",
    company: "Harborview Software",
    location: "Remote (US)",
    remote: true,
    employmentType: "full_time",
    salary: { min: 160000, max: 190000, period: "year" },
    contact: { name: "Dana Whitfield", title: "Engineering Manager" },
    postedAt: "2026-12-17",
    description: `Harborview builds scheduling and billing software for independent clinics.

What you'll do
- Own features end to end across our React front end and Node.js services
- Design PostgreSQL schemas and APIs for new billing workflows
- Improve test coverage and our CI/CD pipeline

Requirements
- 5+ years of professional software engineering experience
- Strong TypeScript and React skills
- Experience building Node.js services and REST or GraphQL APIs
- Solid PostgreSQL experience, including schema design and migrations
- Experience deploying to AWS

Nice to have
- Experience mentoring other engineers
- Background in healthcare or billing products

Compensation
$160,000 – $190,000 base salary, plus equity and benefits.`,
  },
  {
    id: "j02",
    title: "Backend Engineer, Payments",
    company: "Fernpay",
    location: "Remote (US)",
    remote: true,
    employmentType: "full_time",
    salary: { min: 155000, max: 180000, period: "year" },
    contact: { name: "Luis Ortega", title: "Head of Engineering" },
    postedAt: "2026-12-16",
    description: `Fernpay handles invoicing and payments for 20,000 small businesses.

Requirements
- 4+ years building backend services in Node.js or Go
- PostgreSQL schema design for financial data
- Designing REST or GraphQL APIs used by external developers
- Experience with billing, invoicing or multi-currency payment systems
- Writing automated tests and owning services in production

Nice to have
- Kafka or another event streaming system
- AWS Lambda

Compensation
$155,000 – $180,000 base.`,
  },
  {
    id: "j03",
    title: "Staff Platform Engineer, Kubernetes",
    company: "Gridstack",
    location: "San Francisco, CA (on-site)",
    remote: false,
    employmentType: "full_time",
    salary: { min: 210000, max: 250000, period: "year" },
    contact: { name: "Priya Raman", title: "Director of Infrastructure" },
    postedAt: "2026-12-15",
    description: `Gridstack runs the compute platform behind thousands of data pipelines.

Requirements
- 10+ years of infrastructure or platform engineering
- Deep Kubernetes experience operating large multi-tenant clusters
- Infrastructure as code with Terraform
- Production Go programming
- SRE practices: on-call, incident response, capacity planning

Nice to have
- Service mesh experience (Istio or Linkerd)

This role is on-site five days a week in our San Francisco office.

Compensation
$210,000 – $250,000 base.`,
  },
  {
    id: "j04",
    title: "Product Engineer",
    company: "Lumen Notes",
    location: "Denver, CO (hybrid)",
    remote: false,
    employmentType: "full_time",
    salary: { min: 140000, max: 165000, period: "year" },
    contact: { name: "Sam Okafor", title: "CTO" },
    postedAt: "2026-12-17",
    description: `Lumen Notes is a note-taking app for research teams. We're 14 people, mostly engineers.

Requirements
- 3+ years building web products with React or Next.js
- Comfortable with Node.js on the server
- Product sense: you talk to users and shape what you build
- Work closely with designers on interaction details

Nice to have
- PostgreSQL
- Experience at an early-stage startup

Hybrid: two days a week in our Denver office.

Compensation
$140,000 – $165,000 plus meaningful equity.`,
  },
  {
    id: "j05",
    title: "Frontend Engineer (6-month contract)",
    company: "Quillworks",
    location: "Remote",
    remote: true,
    employmentType: "contract",
    salary: { min: 85, max: 100, period: "hour" },
    contact: { name: "Hannah Lee", title: "Design Systems Manager" },
    postedAt: "2026-12-14",
    description: `Quillworks needs a contractor to help rebuild our component library.

Requirements
- Expert React and TypeScript
- Building accessible components that meet WCAG AA
- Experience with design systems and Storybook
- Next.js experience
- Writing tests for UI components

Compensation
$85 – $100 per hour.`,
  },
  {
    id: "j06",
    title: "Machine Learning Engineer, LLM Training",
    company: "Cobalt AI",
    location: "Remote (US)",
    remote: true,
    employmentType: "full_time",
    salary: { min: 180000, max: 220000, period: "year" },
    contact: { name: "Marcus Hale", title: "Research Lead" },
    postedAt: "2026-12-16",
    description: `Cobalt AI trains domain-specific language models for legal teams.

Requirements
- 3+ years training deep learning models with PyTorch
- Experience fine-tuning large language models
- Distributed training on multi-GPU clusters with CUDA
- Strong Python and ML research background, published work a plus

Compensation
$180,000 – $220,000 base.`,
  },
  {
    id: "j07",
    title: "Senior Product Designer",
    company: "Brightloop",
    location: "Remote (US)",
    remote: true,
    employmentType: "full_time",
    salary: { min: 140000, max: 165000, period: "year" },
    contact: { name: "Elena Novak", title: "Head of Design" },
    postedAt: "2026-12-17",
    description: `Brightloop makes budgeting software for households.

What you'll do
- Lead design for our core budgeting experience on web and mobile
- Plan and run user research and usability testing
- Contribute to and extend our design system

Requirements
- 5+ years of product design experience
- Expert in Figma, including prototyping
- Experience running user research and usability testing
- Built or maintained a design system
- Designs for accessibility from the start

Nice to have
- Fintech experience

Compensation
$140,000 – $165,000 base.`,
  },
  {
    id: "j08",
    title: "UX Designer, Mobile",
    company: "Fieldnote",
    location: "New York, NY (hybrid)",
    remote: false,
    employmentType: "full_time",
    salary: { min: 120000, max: 145000, period: "year" },
    contact: { name: "Theo Grant", title: "Design Director" },
    postedAt: "2026-12-15",
    description: `Fieldnote helps field technicians log their work from a phone.

Requirements
- 3+ years designing mobile apps for iOS and Android
- Wireframing and interactive prototyping
- Fluent in Figma
- Clear UX writing for small screens
- Experience partnering with engineers through launch

Hybrid: three days a week in our New York office.

Compensation
$120,000 – $145,000.`,
  },
  {
    id: "j09",
    title: "Brand and Marketing Designer",
    company: "Saltwater Co.",
    location: "Los Angeles, CA (on-site)",
    remote: false,
    employmentType: "full_time",
    salary: { min: 85000, max: 100000, period: "year" },
    contact: null,
    postedAt: "2026-12-13",
    description: `Saltwater Co. is a surf apparel brand.

Requirements
- Brand identity work across print and packaging
- Adobe Illustrator and Photoshop
- Motion graphics in After Effects
- Designing seasonal marketing campaigns

On-site in Los Angeles.

Compensation
$85,000 – $100,000.`,
  },
  {
    id: "j10",
    title: "Design Systems Lead",
    company: "Atlas Bank",
    location: "Remote (US)",
    remote: true,
    employmentType: "full_time",
    salary: { min: 170000, max: 200000, period: "year" },
    contact: { name: "Rachel Kim", title: "VP of Design" },
    postedAt: "2026-12-16",
    description: `Atlas Bank is building a design system shared by 12 product teams.

Requirements
- 7+ years of product design, including 2+ years leading design systems
- Deep Figma expertise, including component libraries and variables
- Accessibility expertise (WCAG AA)
- Experience working with engineers on React component libraries
- Leading and mentoring a team of designers

Compensation
$170,000 – $200,000 base.`,
  },
  {
    id: "j11",
    title: "Analytics Engineer (Contract)",
    company: "Hearth Analytics",
    location: "Remote",
    remote: true,
    employmentType: "contract",
    salary: { min: 95, max: 120, period: "hour" },
    contact: { name: "Owen Park", title: "Head of Data" },
    postedAt: "2026-12-17",
    description: `Hearth Analytics needs a contractor for a 6-month warehouse rebuild.

Requirements
- Expert SQL
- Production dbt projects
- Snowflake
- Data modeling for analytics (dimensional or similar)
- Building dashboards in Looker or Tableau

Compensation
$95 – $120 per hour, 6-month contract, fully remote.`,
  },
  {
    id: "j12",
    title: "Freelance Data Engineer, Airflow and BigQuery",
    company: "Kitewing",
    location: "Remote",
    remote: true,
    employmentType: "contract",
    salary: { min: 85, max: 110, period: "hour" },
    contact: { name: "Ines Duarte", title: "COO" },
    postedAt: "2026-12-16",
    description: `Kitewing, a 30-person subscription business, needs help with its data pipelines.

Requirements
- Python for data pipelines
- Orchestrating ETL with Airflow
- Loading and modeling data in BigQuery
- Comfortable working with business stakeholders

Nice to have
- Experience with Stripe or HubSpot data

Compensation
$85 – $110 per hour, freelance.`,
  },
  {
    id: "j13",
    title: "Senior Data Analyst",
    company: "Meadowlark Health",
    location: "Chicago, IL (on-site)",
    remote: false,
    employmentType: "full_time",
    salary: { min: 110000, max: 130000, period: "year" },
    contact: { name: "Grace Liu", title: "Analytics Manager" },
    postedAt: "2026-12-15",
    description: `Meadowlark Health runs 40 primary care clinics.

Requirements
- 5+ years of SQL analysis
- Tableau dashboards for operations teams
- Experience with healthcare claims data
- Presenting findings to clinical leadership

On-site in our Chicago office, full time.

Compensation
$110,000 – $130,000.`,
  },
  {
    id: "j14",
    title: "BI Developer, Looker",
    company: "Tidewater Logistics",
    location: "Remote (US)",
    remote: true,
    employmentType: "full_time",
    salary: { min: 120000, max: 140000, period: "year" },
    contact: { name: "Ben Adler", title: "Director of Analytics" },
    postedAt: "2026-12-14",
    description: `Tidewater moves freight for 300 retailers.

Requirements
- Building Looker dashboards and LookML models
- Strong SQL
- Data modeling
- Working with Snowflake or BigQuery

Full-time, salaried role.

Compensation
$120,000 – $140,000.`,
  },
  {
    id: "j15",
    title: "Account Executive, Mid-Market",
    company: "Harborview Software",
    location: "Remote (US)",
    remote: true,
    employmentType: "full_time",
    salary: { min: 90000, max: 110000, period: "year" },
    contact: { name: "Carla Mendes", title: "VP of Sales" },
    postedAt: "2026-12-17",
    description: `Harborview builds scheduling and billing software for independent clinics.

Requirements
- 3+ years closing SaaS deals with a quota
- Running a full sales cycle from discovery to negotiation
- Salesforce for pipeline management
- Selling to healthcare practices

Compensation
$90,000 – $110,000 base plus commission.`,
  },
];

export const SAMPLE_JOBS: JobPosting[] = seeds.map((s) =>
  JobPostingSchema.parse({ ...s, source: "Sample jobs", url: null }),
);

export function sampleJob(id: string): JobPosting | undefined {
  return SAMPLE_JOBS.find((j) => j.id === id);
}
