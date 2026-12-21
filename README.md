# Kadans

Offline indoor training planner with a simple ERG ride screen. Progressive web app, plain JavaScript, no build step.

- Calendar, training plans, workout library, predicted difficulty per zone level.
- Ride screen: smart trainer over Bluetooth FTMS (ERG or slope), heart rate strap, optional power meter.
- Rides saved on the device, .FIT download, .FIT import.
- FTP predictor (threshold power, high intensity energy, peak power) with proposals that you accept or ignore.

Runs in Chrome (Windows, Android) and in the Bluefy browser on iPhone (Web Bluetooth). All data stays in the browser (IndexedDB).

The workout library (`data/library.json`) is personal and not in this repository. Load it once per device on the Import page.

Test without hardware: ride screen, menu, "Demo trainer".
