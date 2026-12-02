document.addEventListener('DOMContentLoaded', () => {
  const errorBox = document.getElementById('global-error');
  const infoBox = document.getElementById('global-info');
  const roomCountLabel = document.getElementById('room-count-label');
  const roomListEl = document.getElementById('room-list');
  const emptyRoomsMsg = document.getElementById('empty-rooms-msg');
  const refreshBtn = document.getElementById('refresh-rooms-btn');
  const createForm = document.getElementById('create-room-form');
  const createBtn = document.getElementById('create-room-btn');
  const roomNameInput = document.getElementById('new-room-name');
  const roomPasswordInput = document.getElementById('new-room-password');

  function clearMessages() {
    errorBox.textContent = '';
    errorBox.classList.add('hidden');
    infoBox.textContent = '';
    infoBox.classList.add('hidden');
  }

  function showError(msg) {
    infoBox.classList.add('hidden');
    errorBox.textContent = msg;
    errorBox.classList.remove('hidden');
  }

  function showInfo(msg) {
    errorBox.classList.add('hidden');
    infoBox.textContent = msg;
    infoBox.classList.remove('hidden');
  }

  function renderRooms(rooms, maxRooms) {
    roomCountLabel.textContent = `${rooms.length} / ${maxRooms}`;
    roomListEl.textContent = '';

    if (rooms.length === 0) {
      emptyRoomsMsg.classList.remove('hidden');
    } else {
      emptyRoomsMsg.classList.add('hidden');
      rooms.forEach((room) => {
        const li = document.createElement('li');
        li.className = 'room-item';

        const infoDiv = document.createElement('div');
        const titleEl = document.createElement('strong');
        titleEl.textContent = room.name;

        const metaEl = document.createElement('div');
        metaEl.className = 'room-meta';
        const expireTime = new Date(room.expiresAt).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        });
        metaEl.textContent = `参加席数: ${room.activeCount} / ${room.maxCapacity} 名 ｜ 有効期限: ${expireTime} まで`;

        infoDiv.appendChild(titleEl);
        infoDiv.appendChild(metaEl);

        const actionBtn = document.createElement('button');
        actionBtn.type = 'button';
        actionBtn.textContent = '入室（工程Bで実装）';
        actionBtn.disabled = true;

        li.appendChild(infoDiv);
        li.appendChild(actionBtn);
        roomListEl.appendChild(li);
      });
    }

    // 5部屋上限到達時は作成フォームのボタンを無効化案内
    if (rooms.length >= maxRooms) {
      createBtn.disabled = true;
      createBtn.textContent = 'ルーム上限（5部屋）に達しています';
    } else {
      createBtn.disabled = false;
      createBtn.textContent = 'ルームを作成する';
    }
  }

  async function fetchRooms() {
    try {
      const res = await fetch('/api/chat/v2/rooms');
      const json = await res.json();
      if (!res.ok || json.status !== 'success') {
        showError(json.message || 'ルーム一覧の取得に失敗しました。');
        return;
      }
      renderRooms(json.data.rooms, json.data.maxRooms);
    } catch (err) {
      showError('サーバーと通信できません。ネットワーク状態を確認してください。');
    }
  }

  refreshBtn.addEventListener('click', () => {
    clearMessages();
    fetchRooms();
  });

  createForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearMessages();

    const name = roomNameInput.value;
    const password = roomPasswordInput.value;

    createBtn.disabled = true;
    try {
      const res = await fetch('/api/chat/v2/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, password }),
      });
      const json = await res.json();

      if (!res.ok || json.status !== 'success') {
        showError(json.message || 'ルームの作成に失敗しました。');
        await fetchRooms();
        return;
      }

      roomNameInput.value = '';
      roomPasswordInput.value = '';
      showInfo(`ルーム「${json.data.room.name}」を作成しました。`);
      await fetchRooms();
    } catch (err) {
      showError('ルーム作成リクエストの送信に失敗しました。');
    } finally {
      createBtn.disabled = false;
    }
  });

  // 初期一覧読み込み
  fetchRooms();
});