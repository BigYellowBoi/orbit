# Send my workouts to Louis's Orbit

Paste this to Claude in the project where the logbook app lives, after adding the Orbit connector (name it exactly **Orbit**).

> Make my logbook app send each finished workout to Louis by itself, through my Orbit connector.
>
> 1. Look at the Orbit connector's `log_workouts` tool. It accepts my app's own workout objects: `{ workouts: [workout] }`.
> 2. Add the server `Orbit` with the tool `log_workouts` to the page's `mcp` capability. Keep everything that is already declared.
> 3. Call it when I tap Finish, and again when I change a workout that is already finished (wait until I stop editing). Never call it for sample data or an unfinished workout.
> 4. Send a copy with only: `date`, `session`, `done`, `startedAt`, `durationSec`, `cardio` (`min`, `dist`, `intervals`) and `exercises` (`key`, `name`, `unit`, `u`, `sets` with `w`, `r`, `done`), plus `cycle`: `{ number, start, end, label }` for the workout's date, worked out when it is sent with the app's own `cycleRange(date)` and `CYCLE[cycleDay(date)].label`. Louis's app groups by it. Take `name` from the exercise catalogue, so new exercises show properly. Leave out notes, pain, injuries, ratings and heart rate.
> 5. Saving the workout must never wait for this or fail because of it. If sending fails, keep the workout's id in a small list on the device, show a short message, and send it again the next time I finish a workout or tap a Send to Louis button in settings.
> 6. Sending the same workout twice is safe: it replaces the old copy.
> 7. If a later change renames these fields, keep this copy in the same shape.
>
> Then send all my past workouts once with `log_workouts`, and tell me about any it skipped.
