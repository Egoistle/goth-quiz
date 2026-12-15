const STORAGE_KEY = 'goth-quiz-questions';

function loadQuestions() {
    const text = localStorage.getItem(STORAGE_KEY);
    if (text === null) {
        return [];
    }
    return JSON.parse(text);
}
function saveQuestions() {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(questions));
    } catch (error) {
        console.error(error);
        alert('Storage is full. Try fewer or smaller photos.');
    }
}

function shrinkImage(file) {
    return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
            const scale = Math.min(1, 900 / Math.max(img.width, img.height));
            const canvas = document.createElement('canvas');
            canvas.width = Math.round(img.width * scale);
            canvas.height = Math.round(img.height * scale);
            canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
            URL.revokeObjectURL(img.src);
            resolve(canvas.toDataURL('image/jpeg', 0.8));
        };
        img.src = URL.createObjectURL(file);
    });
}

let questions = loadQuestions();
let questionTime = Number(localStorage.getItem('goth-quiz-time')) || 20;

// which top bar belongs to which screen (screens not listed have none)
const BARS = { editor: 'editorbar', host: 'lobbybar', question: 'gamebar', reveal: 'gamebar', board: 'gamebar', final: 'gamebar' };

function showScreen(id) {
    for (const screen of document.querySelectorAll('.screen')) {
        screen.hidden = true;
    }
    document.getElementById(id).hidden = false;
    for (const bar of document.querySelectorAll('.topbar')) {
        bar.hidden = bar.id !== BARS[id];
    }
}
for (const button of document.querySelectorAll('[data-go]')) {
    button.addEventListener('click', () => {
        showScreen(button.dataset.go);
    });
}

function updateCount() {
    const countText = document.getElementById('question-count');
    countText.textContent = questions.length + ' portraits';
    document.getElementById('home-count').textContent = questions.length > 0
        ? questions.length + ' portraits ready in this browser'
        : 'No questions yet. Start in the editor.';
}

function renderQuestions() {
    const list = document.getElementById('question-list');
    list.innerHTML = '';

    questions.forEach((q, i) => {
        const card = document.createElement('div');
        card.className = 'qcard';

        const number = document.createElement('h3');
        number.textContent = 'No. ' + (i + 1);
        card.append(number);

        const photo = document.createElement('div');
        photo.className = 'thumb';
        if (q.img) {
            const img = document.createElement('img');
            img.src = q.img;
            photo.append(img);
        } else {
            photo.textContent = 'Click to add a photo';
        }

        const fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.accept = 'image/*';
        fileInput.hidden = true;
        fileInput.addEventListener('change', async () => {
            const file = fileInput.files[0];
            if (!file) return;
            q.img = await shrinkImage(file);
            saveQuestions();
            renderQuestions();
        });

        photo.addEventListener('click', () => fileInput.click());
        card.append(photo, fileInput);

        const toggle = document.createElement('div');
        toggle.className = 'toggle';
        for (const choice of ['real', 'fake']) {
            const btn = document.createElement('button');
            btn.textContent = choice === 'real' ? 'Real Goth' : 'Fake Goth';
            btn.className = choice;
            if (q.answer === choice) {
                btn.classList.add('on');
            }
            btn.addEventListener('click', () => {
                q.answer = choice;
                saveQuestions();
                renderQuestions();
            });
            toggle.append(btn);
        }
        card.append(toggle);

        const who = document.createElement('input');
        who.placeholder = 'Who is it? (Optional)';
        who.value = q.who;
        who.addEventListener('input', () => {
            q.who = who.value;
            saveQuestions();
        });
        card.append(who);

        const note = document.createElement('textarea');
        note.placeholder = 'Optional note, shown after the answer';
        note.rows = 2;
        note.value = q.note;
        note.addEventListener('input', () => {
            q.note = note.value;
            saveQuestions();
        });
        card.append(note);

        const removeBtn = document.createElement('button');
        removeBtn.textContent = '✕ Remove';
        removeBtn.className = 'btn small';
        removeBtn.addEventListener('click', () => {
            if (confirm('Remove this portrait?')) {
                questions.splice(i, 1);
                saveQuestions();
                renderQuestions();
            }
        });
        card.append(removeBtn);
        list.append(card);
    });

    updateCount();
}

document.getElementById('add-question').addEventListener('click', () => {
    questions.push({ img: '', answer: 'real', who: '', note: '' });
    saveQuestions();
    renderQuestions();
});

document.getElementById('export-btn').addEventListener('click', () => {
    const text = JSON.stringify(questions);
    const blob = new Blob([text], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'goth-quiz-questions.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});

document.getElementById('import-btn').addEventListener('click', () => {
    document.getElementById('import-file').click();
});

document.getElementById('import-file').addEventListener('change', async () => {
    const picker = document.getElementById('import-file');
    const file = picker.files[0];
    if (!file) return;
    try {
        const text = await file.text();
        questions = JSON.parse(text);
        saveQuestions();
        renderQuestions();
    } catch (error) {
        alert('That file is not a question set from this game.');
    }
    picker.value = '';
});

/* ---------- live game ---------- */
const BROKER = 'wss://broker.hivemq.com:8884/mqtt';
const TOPIC_BASE = 'goth-quiz/culahameronjelena666/';

let client = null;
let pin = null;
let players = [];
let current = -1;
let timer = null;
let timeLeft = 0;
let questionStart = 0;
let phase = 'lobby';
const OFFLINE_AFTER = 12000;
let sweepTimer = null;

function isOnline(player) {
    return Date.now() - player.lastSeen < OFFLINE_AFTER;
}

function checkAllAnswered() {
    const online = players.filter(isOnline);
    const answered = players.filter(p => p.answers[current]).length;
    document.getElementById('q-answered').textContent = answered;
    document.getElementById('q-total').textContent = online.length;
    if (online.length > 0 && online.every(p => p.answers[current])) {
        clearInterval(timer);
        endQuestion();
    }
}

function sweep() {
    if (phase === 'lobby') {
        const before = players.length;
        players = players.filter(isOnline);
        if (players.length !== before) {
            renderPlayers();
        }
    } else if (phase === 'question') {
        checkAllAnswered();
    }
}

function startQuestion() {
    phase = 'question';
    current++;
    const q = questions[current];

    document.getElementById('q-photo').src = q.img;
    document.getElementById('q-count').textContent = 'Portrait ' + (current + 1) + ' of ' + questions.length;
    document.getElementById('q-answered').textContent = 0;
    document.getElementById('q-total').textContent = players.length;
    showScreen('question');

    client.publish(TOPIC_BASE + pin + '/to-all', JSON.stringify({ type: 'question', number: current }));

    questionStart = Date.now();
    timeLeft = questionTime;
    updateTimer();
    clearInterval(timer);
    timer = setInterval(() => {
        timeLeft--;
        updateTimer();
        if (timeLeft <= 0) {
            clearInterval(timer);
            endQuestion();
        }
    }, 1000);
}

function updateTimer() {
    const secs = document.getElementById('q-timer');
    secs.textContent = timeLeft;
    secs.classList.toggle('low', timeLeft <= 5);
    // the candle burns down from full height to a small stub
    document.getElementById('q-wax').style.height = (8 + 92 * timeLeft / questionTime) + '%';
}

function endQuestion() {
    phase = 'reveal';
    const q = questions[current];
    let realCount = 0;
    let fakeCount = 0;

    for (const player of players) {
        const answer = player.answers[current];
        let points = 0;
        if (answer) {
            if (answer.choice === 'real') {
                realCount++;
            } else {
                fakeCount++;
            }
            if (answer.choice === q.answer) {
                points = Math.round(1000 * (1 - answer.time / (questionTime * 1000) / 2));
            }
        }
        player.score += points;
        client.publish(TOPIC_BASE + pin + '/to-' + player.id, JSON.stringify({
            type: 'result',
            answered: answer !== undefined,
            correct: points > 0,
            points: points,
            score: player.score
        }));
    }

    document.getElementById('r-photo').src = q.img;
    document.getElementById('r-verdict').textContent = q.answer === 'real' ? 'A true goth.' : 'Just the aesthetic.';
    document.getElementById('r-who').textContent = q.who;
    document.getElementById('r-note').textContent = q.note;
    document.getElementById('r-real').textContent = realCount;
    document.getElementById('r-fake').textContent = fakeCount;
    const tileR = document.getElementById('tile-real');
    const tileF = document.getElementById('tile-fake');
    tileR.classList.remove('win', 'dim');
    tileF.classList.remove('win', 'dim');

    if (q.answer === 'real') {
        tileR.classList.add('win');
        tileF.classList.add('dim');
    } else {
        tileF.classList.add('win');
        tileR.classList.add('dim');
    }

    showScreen('reveal');
}

function showBoard() {
    const ranked = [...players].sort((a, b) => b.score - a.score);
    const list = document.getElementById('board-list');
    list.innerHTML = '';

    ranked.slice(0, 5).forEach((player, i) => {
        const row = document.createElement('div');
        row.className = 'brow';

        const rank = document.createElement('span');
        rank.className = 'rk';
        rank.textContent = i + 1;

        const name = document.createElement('span');
        name.className = 'nm';
        name.textContent = player.name;

        const score = document.createElement('span');
        score.className = 'sc';
        score.textContent = player.score;

        row.append(rank, name, score);
        list.append(row);
    });

    document.getElementById('board-sub').textContent = 'after portrait ' + (current + 1) + ' of ' + questions.length;
    const nextBtn = document.getElementById('board-next');
    nextBtn.textContent = current < questions.length - 1 ? 'Next portrait' : 'The final rites';
    showScreen('board');
}

function showFinal() {
    phase = 'final';
    const ranked = [...players].sort((a, b) => b.score - a.score);
    const podium = document.getElementById('podium');
    podium.innerHTML = '';

    const order = [1, 0, 2];
    const heights = [170, 230, 130];
    order.forEach((place, i) => {
        const player = ranked[place];
        if (!player) return;

        const pod = document.createElement('div');
        pod.className = 'pod';

        const name = document.createElement('div');
        name.className = 'nm';
        name.textContent = player.name;

        const stone = document.createElement('div');
        stone.className = 'stone';
        stone.style.height = heights[i] + 'px';
        stone.textContent = place + 1;

        const points = document.createElement('small');
        points.textContent = player.score + ' pts';
        stone.append(points);

        pod.append(name, stone);
        podium.append(pod);
    });

    const rest = ranked.slice(3).map(p => p.name + ' (' + p.score + ')');
    document.getElementById('also').textContent = rest.length > 0 ? 'Also risen from the grave: ' + rest.join(' · ') : '';

    ranked.forEach((player, i) => {
        client.publish(TOPIC_BASE + pin + '/to-' + player.id, JSON.stringify({
            type: 'final',
            rank: i + 1,
            score: player.score,
            total: players.length
        }));
    });

    showScreen('final');
}

document.getElementById('standings-btn').addEventListener('click', showBoard);

document.getElementById('board-next').addEventListener('click', () => {
    if (current < questions.length - 1) {
        startQuestion();
    } else {
        showFinal();
    }
});

function renderPlayers() {
    const list = document.getElementById('player-list');
    list.innerHTML = '';
    for (const player of players) {
        const chip = document.createElement('div');
        chip.className = 'chip';
        chip.textContent = player.name;
        list.append(chip);
    }
    const plrCount = document.getElementById('player-count');
    plrCount.textContent = players.length;
    const startBtn = document.getElementById('start-btn');
    startBtn.disabled = (players.length === 0);
}

document.getElementById('start-btn').addEventListener('click', () => {
    if (questions.length === 0) {
        alert('Add some questions in the editor first');
        return;
    }
    current = -1;
    startQuestion();
});

function startHost() {
    phase = 'lobby';
    clearInterval(sweepTimer);
    sweepTimer = setInterval(sweep, 2000);
    function sendTo(id, message) {
        client.publish(TOPIC_BASE + pin + '/to-' + id, JSON.stringify(message));
    }
    function sendState(player) {
        if (phase === 'lobby') {
            sendTo(player.id, { type: 'welcome' });
        } else if (phase === 'question') {
            if (player.answers[current]) {
                sendTo(player.id, { type: 'sealed' });
            } else {
                sendTo(player.id, { type: 'question', number: current });
            }
        } else if (phase === 'reveal') {
            sendTo(player.id, { type: 'wait' });
        } else if (phase === 'final') {
            const ranked = [...players].sort((a, b) => b.score - a.score);
            sendTo(player.id, { type: 'final', rank: ranked.indexOf(player) + 1, score: player.score, total: players.length });
        }
    }
    pin = String(Math.floor(100000 + Math.random() * 900000));
    players = [];
    document.getElementById('pin').textContent = pin;
    document.getElementById('lobby-meta').textContent = questions.length + ' portraits · ' + questionTime + 's each';
    document.getElementById('game-pin').textContent = 'PIN ' + pin;
    const url = location.href.split('#')[0] + '#pin=' + pin;
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    document.getElementById('qr').innerHTML = qr.createSvgTag({ cellSize: 6, margin: 0, scalable: true });
    document.getElementById('join-url').textContent = url;
    renderPlayers();
    showScreen('host');

    client = mqtt.connect(BROKER);
    client.on('connect', () => {
        client.subscribe(TOPIC_BASE + pin + '/to-host');
    });
    client.on('message', (topic, payload) => {
        const message = JSON.parse(payload.toString());
        const sender = players.find(p => p.id === message.id);
        if (sender) {
            sender.lastSeen = Date.now();
        }
        if (message.type === 'join') {
            let player = players.find(p => p.name.toLowerCase() === message.name.toLowerCase());
            if (player && player.id !== message.id && isOnline(player)) {
                sendTo(message.id, { type: 'name-taken' });
                return;
            }
            if (player) {
                player.id = message.id;
            } else {
                player = { id: message.id, name: message.name, score: 0, answers: {} };
                players.push(player);
            }
            player.lastSeen = Date.now();
            renderPlayers();
            sendState(player);
        } else if (message.type === 'answer') {
            const player = players.find(p => p.id === message.id);
            if (!player || message.number !== current || player.answers[current]) {
                return;
            }
            player.answers[current] = { choice: message.choice, time: Date.now() - questionStart };
            checkAllAnswered();
        }
    });
}

let myId = null;
let myName = '';
let myScore = 0;
let gameOver = false;

function updatePbar() {
    for (const el of document.querySelectorAll('.p-name')) el.textContent = myName;
    for (const el of document.querySelectorAll('.p-score')) el.textContent = myScore + ' pts';
}
let pingTimer = null;
let questionNumber = -1;

function makeId() {
    return Math.random().toString(36).slice(2, 10);
}

function showWaiting(title, text) {
    document.getElementById('wait-title').textContent = title;
    document.getElementById('wait-text').textContent = text;
    updatePbar();
    showScreen('wait');
}

function joinGame(gamePin, name) {
    myId = makeId();
    pin = gamePin;
    myName = name;
    myScore = 0;
    gameOver = false;
    showWaiting('Summoning…', '');

    client = mqtt.connect(BROKER);
    clearInterval(pingTimer);
    pingTimer = setInterval(() => {
        client.publish(TOPIC_BASE + pin + '/to-host', JSON.stringify({ type: 'ping', id: myId }));
    }, 4000);
    client.on('connect', () => {
        client.subscribe(TOPIC_BASE + pin + '/to-' + myId);
        client.subscribe(TOPIC_BASE + pin + '/to-all');
        client.publish(TOPIC_BASE + pin + '/to-host', JSON.stringify({ type: 'join', id: myId, name: name }));
    });
    client.on('message', (topic, payload) => {
        const message = JSON.parse(payload.toString());
        if (message.type === 'welcome') {
            showWaiting('You are in.', 'Watch the big screen. The ritual begins soon.');
        } else if (message.type === 'question') {
            questionNumber = message.number;
            document.getElementById('a-count').textContent = 'Portrait ' + (message.number + 1);
            updatePbar();
            showScreen('answer');
        } else if (message.type === 'result') {
            myScore = message.score;
            if (!message.answered) {
                showWaiting('Too slow.', 'The candle burned out before you chose.');
            } else if (message.correct) {
                showWaiting('Correct.', '+' + message.points + ' points');
            } else {
                showWaiting('Deceived!', 'Better luck with the next portrait.');
            }
        } else if (message.type === 'final') {
            clearInterval(pingTimer);
            gameOver = true;
            myScore = message.score;
            let title;
            if (message.rank === 1) {
                title = 'Victor.';
            } else if (message.rank <= 3) {
                title = 'On the podium.';
            } else {
                title = 'Rest in peace.';
            }
            showWaiting(title, 'You placed ' + message.rank + ' of ' + message.total + ' with ' + message.score + ' points.');
        } else if (message.type === 'sealed') {
            showWaiting('Answer sealed.', 'Waiting for the candle to burn out...');
        } else if (message.type === 'wait') {
            showWaiting('Hold still.', 'The next portrait is coming.');
        } else if (message.type === 'name-taken') {
            clearInterval(pingTimer);
            client.end();
            showScreen('join');
            document.getElementById('join-error').textContent = 'That name is taken. If it is you, wait a few seconds and try again.';
        } else if (message.type === 'closed') {
            clearInterval(pingTimer);
            client.end();
            if (!gameOver) {
                showWaiting('The End', 'The host has closed the game.');
            }
        }
    });
}


for (const button of document.querySelectorAll('[data-choice]')) {
    button.addEventListener('click', () => {
        client.publish(TOPIC_BASE + pin + '/to-host', JSON.stringify({ type: 'answer', id: myId, number: questionNumber, choice: button.dataset.choice }));
        showWaiting('Answer sealed.', 'Waiting for the candle to burn out…');
    });
}

document.getElementById('join-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const gamePin = document.getElementById('join-pin').value;
    const name = document.getElementById('join-name').value.trim();

    const joinErr = document.getElementById('join-error');
    const errors = [];
    if (gamePin.length !== 6) {
        errors.push('The PIN has 6 digits.');
    }
    if (name === '') {
        errors.push('Give yourself a name.');
    }
    if (errors.length > 0) {
        joinErr.textContent = errors.join('\n');
        return;
    }
    joinGame(gamePin, name);
});

document.getElementById('host-btn').addEventListener('click', startHost);

/* ---------- top bar buttons ---------- */
const timeSelect = document.getElementById('time-select');
timeSelect.value = questionTime;
timeSelect.addEventListener('change', () => {
    questionTime = Number(timeSelect.value);
    localStorage.setItem('goth-quiz-time', questionTime);
});

for (const button of document.querySelectorAll('.fs-btn')) {
    button.addEventListener('click', () => {
        if (document.fullscreenElement) {
            document.exitFullscreen();
        } else {
            document.documentElement.requestFullscreen();
        }
    });
}

function endGame() {
    if (phase !== 'final' && !confirm('End the game for everyone?')) {
        return;
    }
    client.publish(TOPIC_BASE + pin + '/to-all', JSON.stringify({ type: 'closed' }));
    clearInterval(timer);
    clearInterval(sweepTimer);
    const oldClient = client;
    setTimeout(() => oldClient.end(), 300);
    phase = 'lobby';
    showScreen('home');
}

for (const button of document.querySelectorAll('.end-btn')) {
    button.addEventListener('click', endGame);
}

document.getElementById('snuff-btn').addEventListener('click', () => {
    if (phase === 'question') {
        clearInterval(timer);
        endQuestion();
    }
});

renderQuestions();

const hash = location.hash;

if (hash.startsWith('#pin=')) {
    document.getElementById('join-pin').value = hash.slice(5);
    showScreen('join');
    document.getElementById('join-name').focus();
}