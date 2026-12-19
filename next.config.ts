import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["@prisma/client", "prisma"],
  /**
   * Foundation became Stewardship. Old links keep working: each lands on the matching
   * Stewardship view, which is behind sign-in and opens only the signed-in person's own
   * budgets (the budget is chosen server-side from what they own). Temporary redirects,
   * so the cutover can be reversed.
   */
  async redirects() {
    return [
      { source: "/foundation", destination: "/stewardship", permanent: false },
      { source: "/foundation/budget", destination: "/stewardship/budget", permanent: false },
      { source: "/foundation/business", destination: "/stewardship/budget?kind=business", permanent: false },
      { source: "/foundation/advisor", destination: "/stewardship/foresight", permanent: false },
      { source: "/foundation/:tool(debt|net-worth|debt-consolidation|statements)", destination: "/stewardship/:tool", permanent: false },
      { source: "/foundation/:rest*", destination: "/stewardship", permanent: false },
    ];
  },
};

export default nextConfig;
