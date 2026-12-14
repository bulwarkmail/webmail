export class SchedulingError extends Error {
  constructor(public status: number) { super('Scheduling operation refused'); }
}
