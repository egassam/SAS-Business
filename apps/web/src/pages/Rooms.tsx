import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { MAX_ROOMS, roomNameProblem } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { rooms as roomsApi, scheduling, type Room, type Service } from "../lib/scheduling";

type Message = { kind: "success" | "error"; text: string } | null;

/**
 * Treatment rooms. Once a business has rooms, two visits never share a room at the
 * same time: each booking takes a free room the service can use.
 */
export function Rooms() {
  const { business } = useCurrentBusiness();
  const [list, setList] = useState<Room[] | null>(null);
  const [services, setServices] = useState<Service[]>([]);
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState<string | undefined>();
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const canManage = business?.permissions.includes("business:manage") ?? false;

  const load = useCallback(() => {
    if (!business) return;
    roomsApi
      .list(business.id)
      .then((r) => setList(r.rooms))
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load rooms." }));
    scheduling
      .services(business.id)
      .then((r) => setServices(r.services))
      .catch(() => setServices([]));
  }, [business]);
  useEffect(load, [load]);

  if (!business) return <p role="status">Loading…</p>;
  const businessId = business.id;

  async function add(e: FormEvent) {
    e.preventDefault();
    const problem = roomNameProblem(name);
    setNameError(problem ?? undefined);
    if (problem) return nameRef.current?.focus();
    setBusy(true);
    try {
      await roomsApi.add(businessId, name.trim());
      setMessage({ kind: "success", text: `${name.trim()} added.` });
      setName("");
      load();
      nameRef.current?.focus();
    } catch (err) {
      setNameError(err instanceof ApiError ? err.message : "Could not add the room.");
      nameRef.current?.focus();
    } finally {
      setBusy(false);
    }
  }

  const active = (list ?? []).filter((r) => r.active);

  return (
    <div className="stack">
      <PageTitle>Rooms</PageTitle>
      <p style={{ margin: 0 }}>
        Add your treatment rooms, and the schedule never books two visits in the same room at the same time. Each new visit takes a free room, online booking only offers times
        when a room is free, and you can move a visit to another room from the <Link to="/schedule">schedule</Link>.
      </p>

      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {!list && !message && <p role="status">Loading…</p>}

      {list && canManage && list.length < MAX_ROOMS && (
        <form className="card stack" onSubmit={add} noValidate aria-labelledby="add-room-title">
          <h2 id="add-room-title">Add a room</h2>
          <Field
            ref={nameRef}
            label="Room name"
            value={name}
            maxLength={40}
            autoComplete="off"
            hint="Like Room 1, Blue room or Hot stone suite."
            error={nameError}
            onChange={(e) => setName(e.target.value)}
          />
          <button className="btn btn-block" type="submit" disabled={busy}>
            {busy ? "Adding…" : "Add room"}
          </button>
        </form>
      )}

      {list && (
        <section className="stack" aria-labelledby="rooms-title">
          <h2 id="rooms-title">Your rooms</h2>
          {list.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>
              No rooms yet. Until you add one, visits are booked without a room, the same as before.
            </p>
          ) : (
            <ul className="visit-list">
              {list.map((r) => (
                <RoomItem key={r.id} businessId={businessId} room={r} canManage={canManage} onMessage={setMessage} onChanged={load} />
              ))}
            </ul>
          )}
        </section>
      )}

      {list && list.length > 0 && services.length > 0 && (
        <section className="stack" aria-labelledby="service-rooms-title">
          <h2 id="service-rooms-title">Which services use a room</h2>
          <p className="muted" style={{ margin: 0 }}>
            Turn a room off for work done away from your rooms, like mobile or phone visits. Pick rooms to limit a service to them, or leave them all unticked for any room.
          </p>
          {services.map((s) => (
            <ServiceRooms key={s.id} businessId={businessId} service={s} rooms={active} canManage={canManage} onMessage={setMessage} onChanged={load} />
          ))}
        </section>
      )}
    </div>
  );
}

function RoomItem({ businessId, room, canManage, onMessage, onChanged }: { businessId: string; room: Room; canManage: boolean; onMessage: (m: Message) => void; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(room.name);
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  async function save(body: { name: string; active: boolean }, success: string) {
    setBusy(true);
    try {
      await roomsApi.update(businessId, room.id, body);
      setEditing(false);
      setError(undefined);
      onMessage({ kind: "success", text: success });
      onChanged();
    } catch (err) {
      const text = err instanceof ApiError ? err.message : "Could not save the room.";
      if (editing) setError(text);
      else onMessage({ kind: "error", text });
    } finally {
      setBusy(false);
    }
  }
  const rename = (e: FormEvent) => {
    e.preventDefault();
    const problem = roomNameProblem(name);
    if (problem) return setError(problem);
    void save({ name: name.trim(), active: room.active }, `Renamed to ${name.trim()}.`);
  };

  return (
    <li className="card stack" style={{ gap: "0.5rem" }}>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <strong>{room.name}</strong>
        {!room.active && <span className="badge">Closed</span>}
      </div>
      {!room.active && (
        <p className="hint" style={{ margin: 0 }}>
          Takes no new visits. Visits already in it stay.
        </p>
      )}
      {canManage && !editing && (
        <div className="row">
          <button className="btn btn-secondary" onClick={() => setEditing(true)} disabled={busy}>
            Rename <span className="visually-hidden">{room.name}</span>
          </button>
          <button
            className="btn btn-secondary"
            onClick={() => save({ name: room.name, active: !room.active }, room.active ? `${room.name} is closed. It takes no new visits.` : `${room.name} is open again.`)}
            disabled={busy}
          >
            {room.active ? "Close" : "Reopen"} <span className="visually-hidden">{room.name}</span>
          </button>
        </div>
      )}
      {editing && (
        <form className="stack" style={{ gap: "0.5rem" }} onSubmit={rename} noValidate aria-label={`Rename ${room.name}`}>
          <Field label="New room name" value={name} maxLength={40} autoComplete="off" autoFocus error={error} onChange={(e) => setName(e.target.value)} />
          <div className="row">
            <button className="btn" type="submit" disabled={busy}>
              Save name
            </button>
            <button
              className="btn btn-secondary"
              type="button"
              onClick={() => {
                setEditing(false);
                setName(room.name);
                setError(undefined);
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </li>
  );
}

function ServiceRooms({
  businessId,
  service,
  rooms,
  canManage,
  onMessage,
  onChanged,
}: {
  businessId: string;
  service: Service;
  rooms: Room[];
  canManage: boolean;
  onMessage: (m: Message) => void;
  onChanged: () => void;
}) {
  // Shown at once when ticked; put back if the save fails.
  const saved = { usesRoom: service.usesRoom ?? true, roomIds: (service.roomIds ?? []).filter((id) => rooms.some((r) => r.id === id)) };
  const [state, setState] = useState(saved);
  const { usesRoom, roomIds: chosen } = state;
  const [busy, setBusy] = useState(false);

  async function save(next: { usesRoom: boolean; roomIds: string[] }) {
    const before = state;
    setState(next);
    setBusy(true);
    try {
      await roomsApi.serviceRooms(businessId, service.id, next);
      const names = rooms.filter((r) => next.roomIds.includes(r.id)).map((r) => r.name);
      onMessage({
        kind: "success",
        text: !next.usesRoom ? `${service.name} doesn't use a room.` : names.length ? `${service.name} uses ${names.join(", ")}.` : `${service.name} uses any free room.`,
      });
      onChanged();
    } catch (err) {
      setState(before);
      onMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    } finally {
      setBusy(false);
    }
  }
  const toggleRoom = (id: string) => {
    const roomIds = chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id];
    void save({ usesRoom: true, roomIds });
  };

  return (
    <fieldset className="card stack" style={{ gap: "0.5rem" }} disabled={!canManage || busy}>
      <legend className="legend">{service.name}</legend>
      <label className="choice">
        <input type="checkbox" checked={usesRoom} onChange={() => save({ usesRoom: !usesRoom, roomIds: chosen })} />
        <span>
          <strong>Uses a room</strong>
          <span className="hint">{usesRoom ? (chosen.length ? "Only the rooms ticked below." : "Any free room.") : "Booked without a room."}</span>
        </span>
      </label>
      {usesRoom && rooms.length > 1 && (
        <div className="choice-list" style={{ marginTop: 0 }} role="group" aria-label={`Rooms for ${service.name}`}>
          {rooms.map((r) => (
            <label key={r.id} className="choice">
              <input type="checkbox" checked={chosen.includes(r.id)} onChange={() => toggleRoom(r.id)} />
              <span>
                <strong>{r.name}</strong>
              </span>
            </label>
          ))}
        </div>
      )}
    </fieldset>
  );
}
