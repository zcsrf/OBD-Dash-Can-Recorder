# CAN recorder

A web page that records a car's CAN bus on an Android phone, Chromebook or computer. It works with the OBD-Dash CAN board
(ESP32-S3 with an MCP2515), which sends its log over USB. The page saves the recording on the device, shows the decoded
values live and has buttons to mark what happens in the car.

**Open it in Chrome: https://zcsrf.github.io/OBD-Dash-Can-Recorder/**

After the first visit it also opens without internet. Recordings stay on your device: nothing is uploaded.

## Use

1. Connect the board with a USB cable that carries data. **Don't do this while the board also gets 5 V from the car**, unless
   there is a diode between them.
2. Tap Connect and choose the board.
3. Tap Record, and tap a button at the moment you do something.
4. Tap Stop recording, then Disconnect before you switch off the car.
5. Tap Download to get the CSV file.

The values are for a BMW E90 LCI with the N47 diesel engine and a manual gearbox, on K-CAN. Some come from related models, so
check a value before relying on it.

## Sources of the CAN tables

- The "E90 LCI N47 PT-CAN parameters" spreadsheet
- https://www.loopybunny.co.uk/CarPC/k_can.html
- https://github.com/kmalinich/node-bmw-ref (names only)
- The projects in [THIRD-PARTY.txt](THIRD-PARTY.txt)

This is a copy: the page is developed in the OBD-Dash CAN board project.
