export type Origin = { record_origin?: 'initial' | 'mogilev_model' | 'entered' | null };
type Row = Origin & { id: number };
type Link = Row & { employee_id: number };
export type Department = Row & { name: string; code: string; parent_id: number | null; active: boolean };
export type Position = Row & {
    title: string;
    department_id: number;
    specialty: string;
    slots: number;
    filled: number;
    hourly: number | null;
    requirements: string | null;
    active: boolean;
};
export type Person = Row & {
    scheduled?: boolean;
    name: string;
    personnel_no: string;
    hired: string;
    dismissed: string | null;
    driver_id: number | null;
    position_id: number | null;
    department_id: number | null;
    position: string | null;
    specialty: string | null;
    issue: string | null;
    check: boolean | null;
    surname?: string;
    given_name?: string;
    patronymic?: string;
    phone?: string;
    email?: string;
    address?: string;
    birth_date?: string;
};
export type Account = Row & {
    name: string;
    email: string;
    employee_id: number | null;
    enabled: boolean;
    role: string;
    shared?: boolean;
    sessions: number | null;
    last_login: string | null;
    created: string;
    effective: string[] | null;
};
type Log = Row & { action: string; author: string; details: Record<string, string | number | boolean | null> };
export type Office = {
    consumption: {
        crew_id: number;
        before_ml: number;
        after_ml: number;
        distance: number;
        used_ml: number;
        expected_ml: number;
        variance: number;
        bought_ml: number;
    }[];
    month: {
        day: string;
        planned: number;
        completed: number;
        cancelled: number;
        tickets: number;
        revenue: number;
        fuel: number;
        labor: number;
        materials: number;
        payroll: number;
        meters: number;
    }[];
    secondary: { role: string; user_id: number }[];
    agreements: (Link & {
        number: string;
        starts: string;
        ends: string | null;
        probation_until: string | null;
        terms: string;
        end_reason: string | null;
    })[];
    entitlements: (Link & {
        year: number;
        allotted: number;
        carry: number;
        booked: number;
        remaining: number;
        basis: string;
    })[];
    courses: (Row & {
        kind: string;
        title: string;
        provider: string;
        starts: string;
        ends: string;
        capacity: number;
        filled: number;
    })[];
    enrollment: (Link & { course_id: number; status: string; note: string | null; credential_id: number | null })[];
    duties: (Link & {
        starts: string;
        ends: string;
        pause: number;
        kind: string;
        minutes: number;
        issue: string | null;
    })[];
    staffing_orders: (Link & {
        order_no: string;
        effective: string;
        job_title: string | null;
        author: string;
        kind: string;
        basis: string;
    })[];
    driver_changes: (Row & {
        changed_at: string;
        old_name: string;
        new_name: string;
        reason: string;
        author: string;
        crew_id: number;
    })[];
    service: (Row & {
        title: string;
        bus_id: number;
        due_date: string;
        due_km: number;
        remaining: number;
        days: number;
    })[];
    technicians: { order_id: number; employee_id: number; name: string }[];
    mechanics: (Row & { name: string; issue: string | null })[];
    movements: (Row & {
        order_id: number | null;
        part_id: number;
        qty: number;
        kind: string;
        price: number;
        created_at: string;
        author: string;
    })[];
    tariffs: (Row & {
        title: string;
        line_id: number | null;
        price: number;
        starts: string;
        ends: string;
        active: boolean;
    })[];
    payments: (Row & {
        method: string;
        recorded_at: string;
        ticket_id: number;
        kind: string;
        amount: number;
        author: string;
        trip_id: number;
    })[];

    uid: number;
    self: number | null;
    permissions: string[];
    today: string;
    require_check: boolean;
    departments: Department[];
    positions: Position[];
    people: Person[];
    contracts: (Link & {
        position_id: number;
        starts: string;
        ends: string | null;
        rate: number;
        basis: string;
        order_no: string;
    })[];
    credentials: (Link & {
        kind: string;
        title: string;
        serial: string;
        issuer: string;
        issued: string;
        expires: string | null;
        mandatory: boolean;
        revoked_at: string | null;
        reason: string | null;
    })[];
    contacts: (Link & { name: string; relation: string; phone: string; priority: boolean })[];
    rules: (Row & { kind: string; title: string; position_id: number })[];
    leave: (Link & {
        applicant: number;
        kind: string;
        starts: string;
        ends: string;
        decision: string | null;
        reviewer: string | null;
        status: string;
        reason: string;
    })[];
    hours: (Link & {
        work_date: string;
        start_min: number;
        end_min: number;
        minutes: number;
        pause: number;
        kind: string;
        note: string | null;
        rate: number | null;
        amount: number | null;
        approved_at: string | null;
        reviewer: string | null;
    })[];
    checks: (Link & { note: string; passed: boolean; checked_at: string })[];
    events: (Log & { recorded_at: string; employee_id: number | null })[];
    users: Account[];
    capabilities: { code: string; label: string }[];
    matrix: { role: string; capability: string }[];
    delegations: (Row & {
        user_id: number;
        capability: string;
        starts: string;
        ends: string;
        reason: string;
        revoked_at: string | null;
    })[];
    security: (Log & { created_at: string; target: number | null })[];
};
