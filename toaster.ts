import { PlugSix } from "./plug";
import { delay } from "socket-function/src/batching";
import { exec } from "child_process";
import { formatNumber } from "socket-function/src/formatting/format";

const MAX_OFF_TIME_WITH_IDLE_STATE = 10 * 1000;
const MAX_OFF_TIME_WITHOUT_IDLE_STATE = 90 * 1000;

async function showWindowsNotification(title: string, message: string) {
    // Use PowerShell to show a Windows balloon notification
    const script = `
Add-Type -AssemblyName System.Windows.Forms
$balloon = New-Object System.Windows.Forms.NotifyIcon
$balloon.Icon = [System.Drawing.SystemIcons]::Information
$balloon.BalloonTipTitle = '${title.replace(/'/g, "''")}'
$balloon.BalloonTipText = '${message.replace(/'/g, "''")}'
$balloon.Visible = $true
$balloon.ShowBalloonTip(10000)
Start-Sleep -Seconds 10
$balloon.Dispose()
`;

    return new Promise<void>((resolve, reject) => {
        exec(`powershell -Command "${script.replace(/\r?\n/g, "; ")}"`, (error) => {
            if (error) {
                console.error("Failed to show notification:", error);
                reject(error);
            } else {
                resolve();
            }
        });
    });
}

function formatTime(duration: number) {
    const totalSeconds = Math.floor(duration / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}



async function main() {
    console.log("Starting toaster monitor...");

    let isToasting = false;
    let toastingStartTime: number | undefined;
    let lastToastingDuration = 0;
    let toastingEndTime: number | undefined;
    let powerOffTime: number | undefined;
    let heatTime = 0;
    let prevTime = 0;
    let hasIdleState = false;
    let wasHeating = false;
    let droppedToIdle = false;

    const isOnThreshold = 5 * 1000;
    const isHeatThreshold = 100 * 1000;

    while (true) {
        try {
            const energyData = await PlugSix.getEnergyData();
            const currentPower = energyData.current_power;
            // The air fryer runs for about 30 or 40 seconds after it finishes with the fans to help cool it down, which is very useful. The fans take about ten watts, So we need to consider 10 watts to still be on.
            let nextIsToasting = currentPower > isOnThreshold;


            if (currentPower > isHeatThreshold && prevTime) {
                heatTime += (Date.now() - prevTime);
            }

            prevTime = Date.now();

            if (!isToasting && nextIsToasting) {
                // Toaster just turned on
                isToasting = true;
                toastingStartTime = Date.now();
                console.log("Toaster started!");
                heatTime = 0;
                hasIdleState = false;
            }

            const isHeating = currentPower > isHeatThreshold;
            if (!nextIsToasting) {
                droppedToIdle = false;
            } else if (droppedToIdle && !hasIdleState) {
                hasIdleState = true;
                console.log(`Toaster has an idle state, so it is done once it is off for ${formatTime(MAX_OFF_TIME_WITH_IDLE_STATE)} instead of ${formatTime(MAX_OFF_TIME_WITHOUT_IDLE_STATE)}`);
            } else if (wasHeating && !isHeating) {
                droppedToIdle = true;
            }
            wasHeating = isHeating;
            const maxOffTime = hasIdleState ? MAX_OFF_TIME_WITH_IDLE_STATE : MAX_OFF_TIME_WITHOUT_IDLE_STATE;

            if (nextIsToasting) {
                powerOffTime = undefined;
            } else if (isToasting && powerOffTime === undefined) {
                powerOffTime = Date.now();
            }

            if (isToasting && powerOffTime !== undefined && Date.now() - powerOffTime >= maxOffTime) {
                isToasting = false;
                toastingEndTime = powerOffTime;
                const duration = toastingEndTime - toastingStartTime!;
                lastToastingDuration = duration;
                console.log(`Toaster finished after ${formatTime(duration)}! Showing notification...`);
                showWindowsNotification("Toaster", `Food is done! Toasted for ${formatTime(duration)} (${formatTime(heatTime)} heat, ${formatTime(duration - heatTime)} idle)`).catch(console.error);
                toastingStartTime = undefined;
                powerOffTime = undefined;
                prevTime = 0;
            }

            let statusText: string;
            if (isToasting && toastingStartTime) {
                const duration = Date.now() - toastingStartTime;
                statusText = `Toasting for ${formatTime(duration)} (${formatTime(heatTime)} heat, ${formatTime(duration - heatTime)} idle)`;
                if (powerOffTime !== undefined) {
                    statusText += `, off for ${formatTime(Date.now() - powerOffTime)}`;
                }
            } else if (toastingEndTime) {
                const timeSince = Date.now() - toastingEndTime;
                statusText = `Last toast ${formatTime(timeSince)} ago, for ${formatTime(lastToastingDuration)} (${formatTime(heatTime)} heat, ${formatTime(lastToastingDuration - heatTime)} idle)`;
            } else {
                statusText = `Waiting for toast`;
            }

            console.log(`[${new Date().toLocaleTimeString()}] Current power: ${formatNumber(currentPower / 1000)}W, ${statusText}`);

            // Poll every 2 seconds when toasting, 5 seconds otherwise
            await delay(isToasting ? 2000 : 5000);
        } catch (error) {
            console.error("Error polling toaster:", error);
            await delay(5000);
        }
    }
}

main().catch(console.error);

