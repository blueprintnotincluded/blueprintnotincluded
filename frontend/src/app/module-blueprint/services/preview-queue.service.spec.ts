import { TestBed } from "@angular/core/testing";

import { PreviewQueueService } from "./preview-queue.service";

describe("PreviewQueueService", () => {
  let service: PreviewQueueService;

  beforeEach(() => {
    service = new PreviewQueueService(1);
  });

  it("starts the first task immediately and holds later ones", () => {
    const started: string[] = [];
    service.enqueue(() => started.push("a"));
    service.enqueue(() => started.push("b"));
    service.enqueue(() => started.push("c"));

    expect(started).toEqual(["a"]);
  });

  it("starts the next task when the active one finishes", () => {
    const started: string[] = [];
    const first = service.enqueue(() => started.push("a"));
    service.enqueue(() => started.push("b"));

    first.done();
    expect(started).toEqual(["a", "b"]);
  });

  it("removes a waiting task without starting it", () => {
    const started: string[] = [];
    const first = service.enqueue(() => started.push("a"));
    const second = service.enqueue(() => started.push("b"));
    service.enqueue(() => started.push("c"));

    second.done();
    first.done();
    expect(started).toEqual(["a", "c"]);
  });

  it("ignores repeated done() calls", () => {
    const started: string[] = [];
    const first = service.enqueue(() => started.push("a"));
    service.enqueue(() => started.push("b"));
    service.enqueue(() => started.push("c"));

    first.done();
    first.done();
    expect(started).toEqual(["a", "b"]);
  });

  it("starts a waiting urgent task before earlier ones that are not", () => {
    const started: string[] = [];
    const first = service.enqueue(() => started.push("a"));
    service.enqueue(() => started.push("b"));
    service.enqueue(() => started.push("c"), true);
    const fourth = service.enqueue(() => started.push("d"));

    fourth.setUrgent(true);
    first.done();
    expect(started).toEqual(["a", "c"]);
  });

  it("keeps queue order among urgent tasks, and returns to it when urgency is withdrawn", () => {
    const started: string[] = [];
    const first = service.enqueue(() => started.push("a"));
    const second = service.enqueue(() => started.push("b"));
    const third = service.enqueue(() => started.push("c"), true);
    service.enqueue(() => started.push("d"), true);

    third.setUrgent(false);
    first.done();
    expect(started).toEqual(["a", "d"]);
    second.setUrgent(true);
    third.setUrgent(true);
    // "d" is still active: nothing starts until it is done.
    expect(started).toEqual(["a", "d"]);
  });

  it("keeps as many tasks in flight as its limit", () => {
    const four = new PreviewQueueService(4);
    const started: string[] = [];
    const tickets = ["a", "b", "c", "d", "e", "f"].map((name) =>
      four.enqueue(() => started.push(name)),
    );

    expect(started).toEqual(["a", "b", "c", "d"]);
    tickets[1].done();
    expect(started).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("defaults to four in flight", () => {
    const started: number[] = [];
    const service = TestBed.inject(PreviewQueueService);
    for (let i = 0; i < 6; i++) service.enqueue(() => started.push(i));

    expect(started).toEqual([0, 1, 2, 3]);
  });
});
