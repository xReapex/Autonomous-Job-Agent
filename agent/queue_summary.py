"""Worker-facing projection of the guarded autonomous queue."""


def summarize_queue(payload):
    summary = []
    for index, item in enumerate(payload.get('aFaire', [])):
        route = item.get('applicationRoute') or {}
        verified_url = route.get('canonicalUrl') if route.get('status') == 'verified' else None
        summary.append({
            'index': index,
            'company': item.get('company'),
            'title': item.get('title'),
            'url': item.get('lien'),
            'officialUrl': item.get('offreUrl'),
            'employerApplicationUrl': verified_url,
            'applicationRoute': route or None,
            'minutes': item.get('minutes'),
            'status': item.get('statut'),
            'fit': item.get('fit_rating') or item.get('fitRating'),
            'priority': (item.get('priorite') or {}).get('score'),
            'hasReport': bool(item.get('recit')),
            'reportPrefix': (item.get('recit') or '')[:120],
        })
    return {'count': len(summary), 'aFaire': summary}
