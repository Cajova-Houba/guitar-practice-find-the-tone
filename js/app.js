const TONE_TO_GUESS_ELEMENT_ID = "tone-to-guess";
const YOUR_TONE_ELEMENT_ID = "your-tone";
const GUESS_COUNTER_ELEMENT_ID = "guess-counter";
const GUESS_TIMER_ELEMENT_ID = "guess-timer";
const START_STOP_BUTTON_ELEMENT_ID = "start-stop-button";
const STATISTICS_DISPLAY_ELEMENT_ID = "statistics-display";
const INPUT_THRESHOLD_ELEMENT_ID = "input-threshold";
const DETECTED_TONE_ELEMENT_ID = "detected-tone";

/**
 * Pitch detection library (McLeod pitch method). It is an ES module, so it's
 * loaded with a dynamic import() in initAudio().
 */
const PITCHY_URL = "https://cdn.jsdelivr.net/npm/pitchy@4.1.0/+esm";

/**
 * Minimal input volume in dB (0 = loudest possible signal), used when the
 * threshold input element is not available.
 */
const DEFAULT_AUDIO_INPUT_THRESHOLD = -45;

/**
 * Minimal clarity (0..1) of a detected pitch for it to be trusted.
 */
const MIN_PITCH_CLARITY = 0.9;

/**
 * Pitch range of a guitar (drop D low string ~73 Hz, high frets ~1400 Hz).
 * Anything outside is treated as noise.
 */
const MIN_PITCH_HZ = 60;
const MAX_PITCH_HZ = 1500;

/**
 * How many consecutive frames (~16 ms each) a tone must be detected
 * before it counts as player's guess.
 */
const STABLE_TONE_FRAMES = 6;

/**
 * How many consecutive frames without a tone are needed before the same
 * tone can be guessed again, i.e. the player has to re-pluck the string.
 */
const SILENCE_FRAMES = 10;

/**
 * Class used to track game state.
 * Stopped, running paused.
 */
class GameState {
    /**
     * Game states
     */
    PRACTICE_STOPPED = 0;
    PRACTICE_PAUSED = 1;
    PRACTICE_RUNNING = 2;

    constructor() {
        this.state = this.PRACTICE_STOPPED;
    }

    start() {
        this.state = this.PRACTICE_RUNNING;
    }

    pause() {
        this.state = this.PRACTICE_PAUSED;
    }

    stop() {
        this.state = this.PRACTICE_STOPPED;
    }

    isStopped() {
        return this.state === this.PRACTICE_STOPPED;
    }

    isPaused() {
        return this.state === this.PRACTICE_PAUSED;
    }

    isRunning() {
        return this.state === this.PRACTICE_RUNNING;
    }
}

/**
 * Class that holds information about player's guess time.
 */
class GuessTime {
    constructor() {
        /**
         * Timestamp of when a new tone was generated. Used when evaluating 
         * how long it took player to guess the tone.
         */
        this.startTime = new Date().getTime();
    }

    reset() {
        this.startTime = new Date().getTime();
    }

    pause() {
        this.pauseTime = new Date().getTime();
    }

    resume() {
        if (this.pauseTime) {
            this.startTime += new Date().getTime() - this.pauseTime;
            this.pauseTime = null;
        } else {
            this.reset();
        }
    }

    getElapsedTime() {
        return new Date().getTime() - this.startTime;
    }
}

/**
 * For audio input, see initAudio();
 */
var audioCtx;
var audioAnalyser;
var audioTimeData;
var pitchDetector = null;

/**
 * Tone (without octave) detected in the previous frames and for how many frames in a row.
 */
var audioCandidateTone = null;
var audioCandidateFrames = 0;

/**
 * Tone that was last evaluated as a guess. A sustained note is evaluated only once.
 */
var audioLastGuessedTone = null;
var audioSilentFrames = 0;

/**
 * Which tone player should guess.
 */
var toneToGuess = null;

/**
 * How many guesses player has made.
 */
var guessCount = 0;

/**
 * This object holds information about player's guess time.
 */
var guessTime = new GuessTime();
var guessTimer = null;

/**
 * Inner game state
 */
var gameState = new GameState();

/**
 * Statistics about player's performance.
 */
var statistics = new Statistics();

function generateTone() {
    toneToGuess = TONES[Math.floor(Math.random() * TONES.length)];
    console.log("Tone to guess: " + toneToGuess);
    document.getElementById(TONE_TO_GUESS_ELEMENT_ID).innerText = toneToGuess;
}

function animateFret(string, fret, animationName) {
    var fretElement = document.getElementById(getFretElementId(string, fret));  

    // use animation with correct background color if fret is a marker
    if (isFretMarker(fret)) {
        fretElement.style.animation=animationName + "-marker 0.2s";
    } else {
        fretElement.style.animation=animationName + " 1s";
    }
    fretElement.style.animationTimingFunction="ease-in";

    // remove animation after 1 second
    setTimeout(function() {
        fretElement.style.animation="";
        fretElement.style.animationTimingFunction="";
    }, 1000);
}

function displayRightTone(tone, octave) {
    document.getElementById(YOUR_TONE_ELEMENT_ID).innerText = `${tone}${octave}`;
    document.getElementById(YOUR_TONE_ELEMENT_ID).classList.add("right-tone");
    document.getElementById(YOUR_TONE_ELEMENT_ID).classList.remove("wrong-tone");
}

function displayWrongTone(tone, octave) {
    document.getElementById(YOUR_TONE_ELEMENT_ID).innerText = `${tone}${octave}`;
    document.getElementById(YOUR_TONE_ELEMENT_ID).classList.remove("right-tone");
    document.getElementById(YOUR_TONE_ELEMENT_ID).classList.add("wrong-tone");
}

/**
 * Actual logic for evaluating player's guess.
 * 
 * @param {string} tone Tone player has guessed.
 * @param {number} octave (Optional) Octave of the tone player has guessed.
 * @param {function} onCorrectCallback (Optional) Callback to execute when player's guess is correct.
 * @param {function} onWrongCallback (Optional) Callback to execute when player's guess is wrong.
 */
function evaluateGuess(tone, octave, onCorrectCallback, onWrongCallback) {
    if (tone === toneToGuess) {
        onCorrectCallback && onCorrectCallback();
        displayRightTone(tone, octave);
        statistics.addGuessTime(toneToGuess, guessTime.getElapsedTime(), 0, 0);
        guessTime.reset();
        guessCount++;
        updateGuessCounterDisplay();
        generateTone();
        console.log("Correct guess!");
    } else {
        onWrongCallback && onWrongCallback();
        displayWrongTone(tone, octave);
        statistics.addIncorrectGuess(toneToGuess);
        console.log("Incorrect guess. Guessed: " + tone + ", correct: " + toneToGuess);
    }

    statistics.storeToCookie(STATISTICS_COOKIE_NAME);
}

function timer() {
    updateGuessTimerDisplay();
}

function updateGuessCounterDisplay() {
    document.getElementById(GUESS_COUNTER_ELEMENT_ID).innerText = guessCount;
}

function updateGuessTimerDisplay() {
    document.getElementById(GUESS_TIMER_ELEMENT_ID).innerText = guessTime.getElapsedTime();
}

function updateStatisticsDisplay() {
    var averages = statistics.getAverages();
    var displayElement = document.getElementById(STATISTICS_DISPLAY_ELEMENT_ID);
    displayElement.innerHTML = "";
    var tableElement = document.createElement("table");
    for (var toneIndex in TONES) {
        var tone = TONES[toneIndex];
        if (tone in averages) {
            var average = averages[tone];
            var rowElement = document.createElement("tr");
            var toneElement = document.createElement("td");
            var averageElement = document.createElement("td");
            toneElement.innerText = tone;
            averageElement.innerText = average.toFixed(2) + "ms";
            rowElement.appendChild(toneElement);
            rowElement.appendChild(averageElement);
            tableElement.appendChild(rowElement);
        }
    }

    displayElement.appendChild(tableElement);

}

function switchStartStopButtonDisplay() {
    var startStopButton = document.getElementById(START_STOP_BUTTON_ELEMENT_ID);

    if (gameState.isStopped()) {
        startStopButton.value = "Start";
    } else if (gameState.isPaused()) {
        startStopButton.value = "Resume";
    } else {
        startStopButton.value = "Pause";
    }
}

function startPauseGame() {
    if (gameState.isStopped() || gameState.isPaused()){
        startGame();
    } else {
        pauseGame();
    }
}

function pauseGame() {
    gameState.pause();
    guessTime.pause();
    clearInterval(guessTimer);
    switchStartStopButtonDisplay();
}

function startGame() {
    // called from the Start button click, which allows the browser to start audio processing
    resumeAudio();

    // if the game was stopped, reset statistics, 
    // reset timer and generate new tone
    // otherwise just resume the game
    if (gameState.isStopped()) {
        statistics.reset();
        generateTone();
        guessTime.reset();
    } else {
        guessTime.resume();
    }
    
    gameState.start(); 
    guessTimer = setInterval(timer, 1);
    
    updateGuessCounterDisplay();
    switchStartStopButtonDisplay();
}

function stopGame() {
    gameState.stop();
    clearInterval(guessTimer);
    guessTime.reset();
    guessCount = 0;

    updateGuessTimerDisplay();
    updateGuessCounterDisplay();
    switchStartStopButtonDisplay();

    // redirect to stats page
    window.location.href = "statistics.html";
}


/**
 * Minimal input volume in dB, taken from the threshold input element.
 */
function getAudioInputThreshold() {
    var thresholdElement = document.getElementById(INPUT_THRESHOLD_ELEMENT_ID);
    if (!thresholdElement) {
        return DEFAULT_AUDIO_INPUT_THRESHOLD;
    }
    return Number(thresholdElement.value);
}

function initAudio() {
    audioCtx = new AudioContext();
    console.log("AudioContext: ", audioCtx);
    console.log("Sample Rate: ", audioCtx.sampleRate);

    audioAnalyser = audioCtx.createAnalyser();
    // longer window = several periods of the low E string, better accuracy
    audioAnalyser.fftSize = 4096;
    audioTimeData = new Float32Array(audioAnalyser.fftSize);

    // Browser voice processing (noise suppression, AGC, echo cancellation)
    // distorts sustained instrument notes, so turn all of it off.
    const constraints = {
        audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
        }
    };

    Promise.all([
        import(PITCHY_URL),
        navigator.mediaDevices.getUserMedia(constraints),
    ])
    .then(([pitchy, stream]) => {
        pitchDetector = pitchy.PitchDetector.forFloat32Array(audioAnalyser.fftSize);

        var source = audioCtx.createMediaStreamSource(stream);
        source.connect(audioAnalyser);

        audioInputHandler();
    })
    .catch(function (err) {
        console.error("Failed to initialise audio input / pitch detector: " + err);
    });
}

/**
 * Browsers keep an AudioContext suspended until the user interacts with the page,
 * so it has to be resumed from a user action (e.g. the Start button).
 */
function resumeAudio() {
    if (audioCtx && audioCtx.state === "suspended") {
        audioCtx.resume();
    }
}

/**
 * Convert a frequency to the nearest equal-tempered tone (A4 = 440 Hz).
 *
 * @param {number} frequency Frequency in Hz.
 * @returns {{tone: string, octave: number, cents: number}}
 */
function freqToTone(frequency) {
    const midi = 12 * Math.log2(frequency / 440) + 69;
    const n = Math.round(midi);
    return {
        tone: TONES[((n % 12) + 12) % 12],
        octave: Math.floor(n / 12) - 1,
        cents: Math.round((midi - n) * 100),
    };
}

function resetAudioGuessState() {
    audioCandidateTone = null;
    audioCandidateFrames = 0;
    audioLastGuessedTone = null;
    audioSilentFrames = 0;
}

/**
 * Runs every animation frame. Detects the pitch of the audio input and once
 * a tone is played steadily for STABLE_TONE_FRAMES frames, evaluates it as a guess.
 * A sustained (ringing) tone is evaluated only once; to guess the same tone again,
 * the player has to mute the string for a moment and play it again.
 */
function audioInputHandler() {
    requestAnimationFrame(audioInputHandler);

    pitchDetector.minVolumeDecibels = getAudioInputThreshold();
    audioAnalyser.getFloatTimeDomainData(audioTimeData);
    const [pitch, clarity] = pitchDetector.findPitch(audioTimeData, audioCtx.sampleRate);
    const detectedToneElement = document.getElementById(DETECTED_TONE_ELEMENT_ID);

    // silence, noise, pick attack or a chord
    if (clarity < MIN_PITCH_CLARITY || pitch < MIN_PITCH_HZ || pitch > MAX_PITCH_HZ) {
        audioCandidateTone = null;
        audioCandidateFrames = 0;
        audioSilentFrames++;
        if (audioSilentFrames >= SILENCE_FRAMES) {
            audioLastGuessedTone = null;
            if (detectedToneElement) {
                detectedToneElement.innerText = "-";
            }
        }
        return;
    }
    audioSilentFrames = 0;

    const detected = freqToTone(pitch);
    if (detectedToneElement) {
        const cents = (detected.cents >= 0 ? "+" : "") + detected.cents;
        detectedToneElement.innerText = `${detected.tone}${detected.octave} (${cents} ct, ${pitch.toFixed(1)} Hz)`;
    }

    if (!gameState.isRunning()) {
        resetAudioGuessState();
        return;
    }

    // Only the tone name matters for the game (not the octave). Comparing names
    // also prevents a decaying note jumping an octave from counting as a new guess.
    if (detected.tone === audioCandidateTone) {
        audioCandidateFrames++;
    } else {
        audioCandidateTone = detected.tone;
        audioCandidateFrames = 1;
    }

    if (audioCandidateFrames < STABLE_TONE_FRAMES || detected.tone === audioLastGuessedTone) {
        return;
    }

    audioLastGuessedTone = detected.tone;
    evaluateGuess(detected.tone, detected.octave);
}
