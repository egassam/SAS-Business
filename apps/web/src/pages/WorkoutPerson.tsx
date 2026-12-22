import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { WorkoutDays } from "../components/WorkoutDays";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { fitness } from "../lib/workouts";

/** One person's workouts, for their trainer and the owner. */
export function WorkoutPerson() {
  const { clientId = "" } = useParams();
  const { business } = useCurrentBusiness();
  const [data, setData] = useState<Awaited<ReturnType<typeof fitness.person>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const id = business?.id;
  useEffect(() => {
    if (!id) return;
    fitness
      .person(id, clientId)
      .then(setData)
      .catch((e) => setError(e instanceof ApiError && e.status !== 404 ? e.message : "These workouts aren't open to you. Only the person's trainer and the owner see them."));
  }, [id, clientId]);
  if (error) return <Alert kind="error">{error}</Alert>;
  if (!data) return <p role="status">Loading…</p>;
  return (
    <div className="stack" style={{ maxWidth: "44rem" }}>
      {/* The name isn't in the page title: browser tabs and history keep titles. */}
      <PageTitle sub={data.name}>Workouts</PageTitle>
      <p className="row" style={{ margin: 0 }}>
        <Link to="/workouts">Back to workouts</Link>
        <Link to={`/clients/${clientId}`}>Client page</Link>
      </p>
      {data.sets.length === 0 ? <p className="muted">Nothing logged yet.</p> : <WorkoutDays sets={data.sets} today={data.today} level={2} />}
    </div>
  );
}
