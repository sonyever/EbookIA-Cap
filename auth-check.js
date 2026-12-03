// Botão de saída e verificação de sessão nas páginas do ebook.
// A proteção de verdade é feita no servidor (Edge Function); este script é só a interface.
(function () {
    'use strict';

    function montarBotao(nome) {
        if (document.getElementById('user-info-container')) return;

        var container = document.createElement('div');
        container.id = 'user-info-container';
        container.style.cssText = 'position:fixed;top:20px;right:20px;background:rgba(10,10,26,.95);backdrop-filter:blur(10px);padding:1rem 1.5rem;border-radius:10px;border:1px solid rgba(0,247,255,.3);box-shadow:0 4px 15px rgba(0,247,255,.2);z-index:1000;display:flex;align-items:center;gap:1rem;';

        var info = document.createElement('div');
        info.style.cssText = 'color:#f0f8ff;font-size:.9rem;';
        info.innerHTML = '<div style="opacity:.7;font-size:.8rem;">Acesso liberado para:</div><div style="font-weight:600;color:#00f7ff;">' + nome + '</div>';

        var sair = document.createElement('button');
        sair.textContent = 'Sair';
        sair.style.cssText = 'background:linear-gradient(135deg,#00f7ff,#ff00c8);border:none;padding:.5rem 1rem;border-radius:5px;color:#0a0a1a;font-weight:bold;cursor:pointer;transition:all .3s ease;font-size:.9rem;';
        sair.addEventListener('mouseenter', function () { this.style.transform = 'translateY(-2px)'; this.style.boxShadow = '0 4px 10px rgba(0,247,255,.4)'; });
        sair.addEventListener('mouseleave', function () { this.style.transform = 'translateY(0)'; this.style.boxShadow = 'none'; });
        sair.addEventListener('click', function () {
            if (confirm('Deseja realmente sair?')) window.location.href = '/api/logout';
        });

        container.appendChild(info);
        container.appendChild(sair);
        document.body.appendChild(container);

        if (window.innerWidth <= 768) {
            container.style.cssText += 'top:10px;right:10px;left:10px;padding:.8rem 1rem;flex-direction:column;gap:.5rem;';
            info.style.textAlign = 'center';
            sair.style.width = '100%';
        }
    }

    fetch('/api/me', { headers: { 'Accept': 'application/json' } })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (dados) {
            if (dados && dados.autenticado) montarBotao(dados.nome);
            else window.location.href = '/login.html';
        })
        .catch(function () {});
})();
