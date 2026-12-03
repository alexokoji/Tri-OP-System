<?php
// Tri-OP client for PHP 7.4 or newer (needs the curl extension). Keep the key on your server.
const BASE_URL = 'https://ops.triconna.com';
function triop(string $method, string $path, array $query = [], ?array $body = null, ?string $idempotencyKey = null, ?string $filePath = null): array {
    $apiKey = getenv('TRIOP_API_KEY');                       // the key Triconna gave you
    $base = getenv('TRIOP_BASE_URL') ?: BASE_URL;
    $url = $base . '/api/v1' . $path . ($query ? '?' . http_build_query($query) : '');
    $headers = ['Authorization: Bearer ' . $apiKey];
    $ch = curl_init($url);
    curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_CUSTOMREQUEST => $method, CURLOPT_TIMEOUT => 30]);
    if ($filePath) {
        curl_setopt($ch, CURLOPT_POSTFIELDS, ['file' => new CURLFile($filePath)]);
    } elseif ($body !== null) {
        $headers[] = 'Content-Type: application/json';
        curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode($body));
    }
    if ($method === 'POST' && !$filePath) $headers[] = 'Idempotency-Key: ' . ($idempotencyKey ?: bin2hex(random_bytes(16)));   // a retry with the same key never creates a second record
    curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
    $raw = curl_exec($ch); $status = curl_getinfo($ch, CURLINFO_RESPONSE_CODE); curl_close($ch);
    $data = json_decode($raw, true);
    if ($status >= 400) throw new RuntimeException("Tri-OP answered $status: " . ($data['message'] ?? ''));
    return $data;
}

// ---- examples: remove the comment marks to try them ----
// $plots = triop('GET', '/plots', ['status' => 'available', 'page_size' => 3]);
// foreach ($plots['data'] as $p) echo $p['estate_code'], ' ', $p['plot_number'], ' ', $p['status'], "\n";
// $lead = triop('POST', '/leads', [], ['name' => 'Tola Bello', 'phone' => '08051112222', 'ready_for_inspection' => true], 'website-lead-5522');
// echo 'lead id: ', $lead['data']['id'], "\n";
