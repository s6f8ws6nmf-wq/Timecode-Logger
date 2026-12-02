#!/usr/bin/env python3
"""Writes the SideStore / AltStore source (sidestore.json) for the iPhone app.
Usage: ios-source.py <path to TCLogger.ipa>   – version/build from ios/project.yml, notes from ios/NOVINKY.txt."""
import json, os, re, sys, datetime

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ipa = sys.argv[1]
yml = open(os.path.join(root, 'ios', 'project.yml'), encoding='utf-8').read()
version = re.search(r'MARKETING_VERSION:\s*"?([0-9.]+)"?', yml).group(1)
build = re.search(r'CURRENT_PROJECT_VERSION:\s*"?([0-9]+)"?', yml).group(1)
try:
    notes = open(os.path.join(root, 'ios', 'NOVINKY.txt'), encoding='utf-8').read().strip()
except OSError:
    notes = ''
base = 'https://media.githubusercontent.com/media/s6f8ws6nmf-wq/Timecode-Logger/main/download/TCLogger.ipa'
url = f'{base}?v={version}.{build}'
icon = 'https://raw.githubusercontent.com/s6f8ws6nmf-wq/Timecode-Logger/main/ios/Resources/Assets.xcassets/AppIcon.appiconset/icon-1024.png'
size = os.path.getsize(ipa)
date = datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
desc = ('Spoločník k aplikácii Timecode Logger na Macu: zapisovanie timecodu s poznámkami, rýchle tlačidlá, '
        'digitálna klapka, knižnice v iPhone (aj bez Macu) so synchronizáciou s Macom, exporty pre strih.')
src = {
    'name': 'Timecode Logger',
    'identifier': 'sk.timecodelogger.source',
    'subtitle': 'TC Logger pre iPhone',
    'description': desc,
    'iconURL': icon,
    'tintColor': '#3DFF8A',
    'website': 'https://github.com/s6f8ws6nmf-wq/Timecode-Logger',
    'apps': [{
        'name': 'TC Logger',
        'bundleIdentifier': 'sk.timecodelogger.companion',
        'developerName': 'CREATIVISION s. r. o.',
        'subtitle': 'Timecode, poznámky a klapka',
        'localizedDescription': desc,
        'iconURL': icon,
        'tintColor': '#3DFF8A',
        'category': 'utilities',
        # current version (older SideStore / AltStore read these fields)
        'version': version,
        'buildVersion': build,
        'versionDate': date,
        'versionDescription': notes,
        'downloadURL': url,
        'size': size,
        'minOSVersion': '16.0',
        'versions': [{
            'version': version, 'buildVersion': build, 'date': date, 'localizedDescription': notes,
            'downloadURL': url, 'size': size, 'minOSVersion': '16.0'
        }],
        'appPermissions': {
            'entitlements': [],
            'privacy': {
                'NSCameraUsageDescription': 'Fotoaparát slúži na naskenovanie QR kódu z Macu a na prečítanie timecodu z displeja.',
                'NSLocalNetworkUsageDescription': 'TC Logger sa pripája k aplikácii Timecode Logger na Macu vo vašej lokálnej sieti.'
            }
        }
    }],
    'news': []
}
print(json.dumps(src, ensure_ascii=False, indent=2))
