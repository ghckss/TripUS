import { fireEvent, render } from "@testing-library/react-native";

import { EmptyTripState, featuredDestinations } from "./empty-trip-state";

it("offers a first trip only when there is no travel history", async () => {
  const create = jest.fn();
  const screen = await render(<EmptyTripState hasTravelHistory={false} onCreate={create} />);
  expect(featuredDestinations).toHaveLength(10);
  expect(screen.getByText("첫 여행을 시작해 볼까요?")).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "첫 여행 만들기" }));
  expect(create).toHaveBeenCalledTimes(1);
});

it("offers a new trip when a completed travel history exists", async () => {
  const screen = await render(<EmptyTripState hasTravelHistory onCreate={jest.fn()} />);
  expect(screen.getByText("다음 여행을 시작해 볼까요?")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "새 여행 만들기" })).toBeOnTheScreen();
  expect(screen.queryByText("첫 여행 만들기")).not.toBeOnTheScreen();
});
