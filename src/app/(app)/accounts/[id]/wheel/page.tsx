import { redirect } from "next/navigation";

/** The Wealth Wheel's allocation view now lives in the Portfolio (the pie). */
export default async function WheelRedirect({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(`/accounts/${id}`);
}
