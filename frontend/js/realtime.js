const atualizacoesDoSistema = new EventSource("/eventos");

atualizacoesDoSistema.addEventListener("atualizacao", () => {
    window.dispatchEvent(new Event("sistema:atualizado"));
});
